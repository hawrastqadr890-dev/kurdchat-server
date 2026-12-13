require('dotenv').config();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const mongoose = require('mongoose');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const path = require('path');
const fs = require('fs');

const app = express();
const server = http.createServer(app);

const io = new Server(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST", "PUT", "DELETE"]
  },
  maxHttpBufferSize: 1e8 // 100MB
});

app.use(cors({ origin: "*" }));
app.use(express.json({ limit: '100mb' }));
app.use(express.urlencoded({ extended: true, limit: '100mb' }));

// فۆڵدەری هەڵگرتنی وێنە و دەنگ و فایلەکان بە کوالێتی ئەسڵی
const uploadDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}
app.use('/uploads', express.static(uploadDir));

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, uploadDir);
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname);
    const uniqueName = `${Date.now()}-${Math.round(Math.random() * 1E9)}${ext}`;
    cb(null, uniqueName);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 100 * 1024 * 1024 }
});

const JWT_SECRET = process.env.JWT_SECRET || 'KurdChat_Super_Secret_Key_2026';

// پەیوەستبوون بە داتابەیس
const MONGO_URI = process.env.MONGO_URI || '';
if (MONGO_URI) {
  mongoose.connect(MONGO_URI)
    .then(() => console.log('✅ پەیوەندی بە داتابەیسەوە کرا بە سەرکەوتوویی'))
    .catch(err => console.error('❌ هەڵە لە پەیوەندی داتابەیس:', err));
} else {
  console.log('⚠️ تکایە لینکی MONGO_URI دابنێ لە بەشی Settings ی Hugging Face');
}

// مۆدێلی بەکارهێنەر
const userSchema = new mongoose.Schema({
  fullName: { type: String, required: true, trim: true },
  username: { type: String, required: true, unique: true, lowercase: true, trim: true },
  password: { type: String, required: true },
  avatar: { type: String, default: '' },
  bio: { type: String, default: 'سڵاو! من لە KurdChat بەشدارم.' },
  friends: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
  settings: {
    darkMode: { type: Boolean, default: true },
    showOnlineStatus: { type: Boolean, default: true },
    readReceipts: { type: Boolean, default: true },
    notificationSound: { type: Boolean, default: true }
  },
  points: { type: Number, default: 0 },
  lastSeen: { type: Date, default: Date.now }
}, { timestamps: true });

const User = mongoose.model('User', userSchema);

// مۆدێلی نامەکان
const messageSchema = new mongoose.Schema({
  sender: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  receiver: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  type: { type: String, enum: ['text', 'image', 'voice', 'file'], default: 'text' },
  text: { type: String, default: '' },
  fileUrl: { type: String, default: '' },
  fileName: { type: String, default: '' },
  fileSize: { type: String, default: '' },
  replyTo: {
    text: { type: String, default: '' },
    senderName: { type: String, default: '' }
  },
  seen: { type: Boolean, default: false }
}, { timestamps: true });

const Message = mongoose.model('Message', messageSchema);

// مۆدێلی ستۆری (دوای ٢٤ کاتژمێر بە شێوەی خۆکار دەسڕێتەوە)
const storySchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  type: { type: String, enum: ['image', 'text'], default: 'text' },
  mediaUrl: { type: String, default: '' },
  caption: { type: String, default: '' },
  bgColor: { type: String, default: 'linear-gradient(135deg, #00a884, #0284c7)' },
  views: [{
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    viewedAt: { type: Date, default: Date.now }
  }],
  expiresAt: {
    type: Date,
    default: () => new Date(Date.now() + 24 * 60 * 60 * 1000)
  }
}, { timestamps: true });

storySchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
const Story = mongoose.model('Story', storySchema);

// فلتەری پشکنینی تۆکن
const authMiddleware = (req, res, next) => {
  const token = req.header('Authorization')?.replace('Bearer ', '');
  if (!token) return res.status(401).json({ message: 'تکایە سەرەتا بچۆ ژوورەوە' });

  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.userId = decoded.userId;
    next();
  } catch (err) {
    res.status(401).json({ message: 'تۆکنەکەت بەسەرچووە، دووبارە بچۆ ژوورەوە' });
  }
};

app.get('/', (req, res) => {
  res.json({ status: 'OK', message: 'سێرڤەری KurdChat بە سەرکەوتوویی کاردەکات!' });
});

// ١. درووستکردنی هەژماری نوێ
app.post('/api/auth/register', async (req, res) => {
  try {
    const { fullName, username, password } = req.body;
    if (!fullName || !username || !password) {
      return res.status(400).json({ message: 'تکایە هەموو خانەکان پڕبکەرەوە' });
    }

    const cleanUsername = username.toLowerCase().replace(/[^a-z0-9_]/g, '');
    if (cleanUsername.length < 3) {
      return res.status(400).json({ message: 'یوسەرنەیم دەبێت لانیکەم ٣ پیت بێت (تەنها پیتی ئینگلیزی و ژمارە)' });
    }

    const existingUser = await User.findOne({ username: cleanUsername });
    if (existingUser) {
      return res.status(400).json({ message: 'ئەم یوسەرنەیمە پێشتر گیراوە، دانەیەکی تر هەڵبژێرە' });
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    const newUser = new User({ fullName, username: cleanUsername, password: hashedPassword });
    await newUser.save();

    const token = jwt.sign({ userId: newUser._id }, JWT_SECRET, { expiresIn: '30d' });
    res.status(201).json({
      message: 'هەژمارەکەت بە سەرکەوتوویی درووستکرا!',
      token,
      user: {
        id: newUser._id,
        fullName: newUser.fullName,
        username: newUser.username,
        avatar: newUser.avatar,
        bio: newUser.bio,
        settings: newUser.settings,
        points: newUser.points
      }
    });
  } catch (err) {
    res.status(500).json({ message: 'هەڵەیەک ڕوویدا لە سێرڤەر', error: err.message });
  }
});

// ٢. چوونەژوورەوە
app.post('/api/auth/login', async (req, res) => {
  try {
    const { username, password } = req.body;
    const cleanUsername = username.toLowerCase().trim();
    const user = await User.findOne({ username: cleanUsername });

    if (!user || !(await bcrypt.compare(password, user.password))) {
      return res.status(400).json({ message: 'یوسەرنەیم یان وشەی نهێنی هەڵەیە' });
    }

    const token = jwt.sign({ userId: user._id }, JWT_SECRET, { expiresIn: '30d' });
    res.json({
      message: 'بەخێربێیتەوە!',
      token,
      user: {
        id: user._id,
        fullName: user.fullName,
        username: user.username,
        avatar: user.avatar,
        bio: user.bio,
        settings: user.settings,
        points: user.points
      }
    });
  } catch (err) {
    res.status(500).