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
  console.log('⚠️ تکایە لینکی MONGO_URI دابنێ لە بەشی Environment Variables');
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
    res.status(500).json({ message: 'هەڵەیەک ڕوویدا لە کاتی چوونەژوورەوە' });
  }
});

// ٣. گەڕان بەدوای بەکارهێنەران
app.get('/api/users/search', authMiddleware, async (req, res) => {
  try {
    const query = req.query.q?.trim();
    if (!query) return res.json([]);

    const users = await User.find({
      _id: { $ne: req.userId },
      $or: [
        { username: { $regex: query, $options: 'i' } },
        { fullName: { $regex: query, $options: 'i' } }
      ]
    })
    .select('fullName username avatar bio points lastSeen')
    .limit(20);

    res.json(users);
  } catch (err) {
    res.status(500).json({ message: 'هەڵە لە کاتی گەڕان' });
  }
});

// ٤. زیادکردنی هاوڕێ
app.post('/api/users/add-friend/:friendId', authMiddleware, async (req, res) => {
  try {
    const user = await User.findById(req.userId);
    const friend = await User.findById(req.params.friendId);
    if (!friend) return res.status(404).json({ message: 'بەکارهێنەر نەدۆزرایەوە' });

    if (!user.friends.includes(friend._id)) {
      user.friends.push(friend._id);
      await user.save();
    }
    if (!friend.friends.includes(user._id)) {
      friend.friends.push(user._id);
      await friend.save();
    }

    res.json({ message: `${friend.fullName} بوو بە هاوڕێت!` });
  } catch (err) {
    res.status(500).json({ message: 'هەڵە لە زیادکردنی هاوڕێ' });
  }
});

// ٥. هێنانی لیستی هاوڕێیان
app.get('/api/users/friends', authMiddleware, async (req, res) => {
  try {
    const user = await User.findById(req.userId).populate('friends', 'fullName username avatar bio lastSeen points');
    res.json(user.friends || []);
  } catch (err) {
    res.status(500).json({ message: 'هەڵە لە هێنانی لیستی هاوڕێیان' });
  }
});

// ٦. نوێکردنەوەی سێتینگ و پرۆفایل (Settings API)
app.put('/api/users/settings', authMiddleware, async (req, res) => {
  try {
    const { fullName, bio, settings, newPassword } = req.body;
    const user = await User.findById(req.userId);
    if (!user) return res.status(404).json({ message: 'بەکارهێنەر نەدۆزرایەوە' });

    if (fullName && fullName.trim().length >= 2) {
      user.fullName = fullName.trim();
    }
    if (typeof bio === 'string') {
      user.bio = bio.trim();
    }
    if (settings) {
      user.settings = {
        darkMode: settings.darkMode ?? user.settings.darkMode,
        showOnlineStatus: settings.showOnlineStatus ?? user.settings.showOnlineStatus,
        readReceipts: settings.readReceipts ?? user.settings.readReceipts,
        notificationSound: settings.notificationSound ?? user.settings.notificationSound
      };
    }
    if (newPassword && newPassword.trim().length >= 6) {
      user.password = await bcrypt.hash(newPassword.trim(), 10);
    }

    await user.save();

    res.json({
      message: 'ڕێکخستنەکان بە سەرکەوتوویی پاشەکەوت کران!',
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
    res.status(500).json({ message: 'هەڵە لە پاشەکەوتکردنی ڕێکخستنەکان' });
  }
});

// ٧. زیادکردنی خاڵی مەتەڵ و یارییەکان و هێنانی ڕیزبەندی (Leaderboard)
app.post('/api/users/points', authMiddleware, async (req, res) => {
  try {
    const addPoints = Number(req.body.points) || 0;
    const user = await User.findByIdAndUpdate(
      req.userId,
      { $inc: { points: addPoints } },
      { new: true }
    );
    res.json({ points: user.points });
  } catch (err) {
    res.status(500).json({ message: 'هەڵە لە زیادکردنی خاڵ' });
  }
});

app.get('/api/users/leaderboard', authMiddleware, async (req, res) => {
  try {
    const me = await User.findById(req.userId);
    const ids = [me._id, ...(me.friends || [])];
    const players = await User.find({ _id: { $in: ids } })
      .select('fullName username points')
      .sort({ points: -1 })
      .limit(20);
    res.json(players);
  } catch (err) {
    res.status(500).json({ message: 'هەڵە لە هێنانی ڕیزبەندی' });
  }
});

// ٨. ئەپلۆدکردنی وێنەی HD، ڤۆیس، و فایل/Doc
app.post('/api/upload', authMiddleware, upload.single('file'), (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ message: 'هیچ فایلێک هەڵنەبژێردراوە' });
    }

    const sizeInBytes = req.file.size;
    let formattedSize = '';
    if (sizeInBytes < 1024 * 1024) {
      formattedSize = `${(sizeInBytes / 1024).toFixed(1)} KB`;
    } else {
      formattedSize = `${(sizeInBytes / (1024 * 1024)).toFixed(2)} MB`;
    }

    res.json({
      fileUrl: `/uploads/${req.file.filename}`,
      fileName: Buffer.from(req.file.originalname, 'latin1').toString('utf8'),
      fileSize: formattedSize
    });
  } catch (err) {
    res.status(500).json({ message: 'هەڵە لە ناردنی فایلەکە' });
  }
});

// ٩. هێنانی نامە کۆنەکانی نێوان دوو هاوڕێ
app.get('/api/messages/:friendId', authMiddleware, async (req, res) => {
  try {
    const myId = req.userId;
    const friendId = req.params.friendId;

    await Message.updateMany(
      { sender: friendId, receiver: myId, seen: false },
      { $set: { seen: true } }
    );

    const messages = await Message.find({
      $or: [
        { sender: myId, receiver: friendId },
        { sender: friendId, receiver: myId }
      ]
    }).sort({ createdAt: 1 }).limit(200);

    res.json(messages);
  } catch (err) {
    res.status(500).json({ message: 'هەڵە لە هێنانی نامەکان' });
  }
});

// ١٠. سیستەمی ستۆری (Stories API)
app.post('/api/stories', authMiddleware, async (req, res) => {
  try {
    const { type, mediaUrl, caption, bgColor } = req.body;
    if (type === 'text' && !caption?.trim()) {
      return res.status(400).json({ message: 'تکایە دەقێک بنووسە بۆ ستۆرییەکەت' });
    }
    if (type === 'image' && !mediaUrl) {
      return res.status(400).json({ message: 'تکایە وێنەیەک هەڵبژێرە' });
    }

    const newStory = new Story({
      user: req.userId,
      type: type || 'text',
      mediaUrl: mediaUrl || '',
      caption: caption?.trim() || '',
      bgColor: bgColor || 'linear-gradient(135deg, #00a884, #0284c7)'
    });

    await newStory.save();

    const me = await User.findById(req.userId);
    if (me && me.friends) {
      me.friends.forEach(friendId => {
        const friendSocketId = onlineUsers.get(friendId.toString());
        if (friendSocketId) {
          io.to(friendSocketId).emit('story_updated');
        }
      });
    }

    res.status(201).json({ message: 'ستۆرییەکەت بە سەرکەوتوویی بڵاوکرایەوە!', story: newStory });
  } catch (err) {
    res.status(500).json({ message: 'هەڵە لە دانانی ستۆری' });
  }
});

app.get('/api/stories', authMiddleware, async (req, res) => {
  try {
    const me = await User.findById(req.userId);
    if (!me) return res.status(404).json({ message: 'بەکارهێنەر نەدۆزرایەوە' });

    const allowedUserIds = [me._id, ...(me.friends || [])];
    const activeStories = await Story.find({
      user: { $in: allowedUserIds },
      expiresAt: { $gt: new Date() }
    })
    .populate('user', 'fullName username avatar')
    .populate('views.user', 'fullName username')
    .sort({ createdAt: 1 });

    const groupedMap = new Map();

    activeStories.forEach(story => {
      const uid = story.user._id.toString();
      if (!groupedMap.has(uid)) {
        groupedMap.set(uid, {
          user: story.user,
          isMine: uid === req.userId,
          stories: [],
          hasUnviewed: false
        });
      }
      const group = groupedMap.get(uid);
      const isViewedByMe = story.views.some(v => v.user && v.user._id.toString() === req.userId);
      if (!isViewedByMe && uid !== req.userId) {
        group.hasUnviewed = true;
      }
      group.stories.push(story);
    });

    const result = Array.from(groupedMap.values());
    result.sort((a, b) => (b.isMine ? 1 : 0) - (a.isMine ? 1 : 0));

    res.json(result);
  } catch (err) {
    res.status(500).json({ message: 'هەڵە لە هێنانی ستۆرییەکان' });
  }
});

app.post('/api/stories/:storyId/view', authMiddleware, async (req, res) => {
  try {
    const story = await Story.findById(req.params.storyId);
    if (!story) return res.status(404).json({ message: 'ستۆری نەدۆزرایەوە' });

    if (story.user.toString() !== req.userId) {
      const alreadyViewed = story.views.some(v => v.user.toString() === req.userId);
      if (!alreadyViewed) {
        story.views.push({ user: req.userId, viewedAt: new Date() });
        await story.save();
      }
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ message: 'هەڵە' });
  }
});

app.delete('/api/stories/:storyId', authMiddleware, async (req, res) => {
  try {
    const story = await Story.findOneAndDelete({ _id: req.params.storyId, user: req.userId });
    if (!story) return res.status(404).json({ message: 'ستۆری نەدۆزرایەوە' });
    res.json({ message: 'ستۆرییەکە سڕایەوە' });
  } catch (err) {
    res.status(500).json({ message: 'هەڵە لە سڕینەوەی ستۆری' });
  }
});

// پەیوەندی ڕاستەوخۆی Socket.io
const onlineUsers = new Map();
const hiddenStatusUsers = new Set();

function broadcastOnlineUsers() {
  const visibleUsers = Array.from(onlineUsers.keys()).filter(uid => !hiddenStatusUsers.has(uid));
  io.emit('online_users_list', visibleUsers);
}

io.on('connection', (socket) => {
  socket.on('user_online', async (userId) => {
    onlineUsers.set(userId, socket.id);
    try {
      const u = await User.findById(userId).select('settings');
      if (u && u.settings && u.settings.showOnlineStatus === false) {
        hiddenStatusUsers.add(userId);
      } else {
        hiddenStatusUsers.delete(userId);
      }
    } catch (e) {}
    broadcastOnlineUsers();
  });

  socket.on('update_online_visibility', ({ userId, showOnlineStatus }) => {
    if (showOnlineStatus) {
      hiddenStatusUsers.delete(userId);
    } else {
      hiddenStatusUsers.add(userId);
    }
    broadcastOnlineUsers();
  });

  socket.on('send_message', async (data) => {
    try {
      const { sender, receiver, type, text, fileUrl, fileName, fileSize, replyTo } = data;
      const newMessage = new Message({
        sender,
        receiver,
        type: type || 'text',
        text: text || '',
        fileUrl: fileUrl || '',
        fileName: fileName || '',
        fileSize: fileSize || '',
        replyTo: replyTo || { text: '', senderName: '' }
      });

      await newMessage.save();

      const receiverSocketId = onlineUsers.get(receiver);
      if (receiverSocketId) {
        io.to(receiverSocketId).emit('receive_message', newMessage);
      }

      socket.emit('message_sent', newMessage);
    } catch (err) {
      console.error('هەڵە لە ناردنی نامە:', err);
    }
  });

  socket.on('typing', ({ senderId, receiverId }) => {
    const receiverSocketId = onlineUsers.get(receiverId);
    if (receiverSocketId) {
      io.to(receiverSocketId).emit('friend_typing', { senderId });
    }
  });

  socket.on('stop_typing', ({ senderId, receiverId }) => {
    const receiverSocketId = onlineUsers.get(receiverId);
    if (receiverSocketId) {
      io.to(receiverSocketId).emit('friend_stop_typing', { senderId });
    }
  });

  socket.on('mark_seen', async ({ readerId, senderId }) => {
    try {
      const reader = await User.findById(readerId).select('settings');
      if (reader && reader.settings && reader.settings.readReceipts === false) return;

      await Message.updateMany(
        { sender: senderId, receiver: readerId, seen: false },
        { $set: { seen: true } }
      );
      const senderSocketId = onlineUsers.get(senderId);
      if (senderSocketId) {
        io.to(senderSocketId).emit('messages_seen_by_friend', { readerId });
      }
    } catch (err) {
      console.error(err);
    }
  });

  // سیگناڵی تێلکردن و کامێرا
  socket.on('call_user', ({ callerId, callerName, receiverId, callType, offer }) => {
    const receiverSocketId = onlineUsers.get(receiverId);
    if (receiverSocketId) {
      io.to(receiverSocketId).emit('incoming_call', { callerId, callerName, callType, offer });
    } else {
      socket.emit('call_user_offline');
    }
  });

  socket.on('answer_call', ({ callerId, answer }) => {
    const callerSocketId = onlineUsers.get(callerId);
    if (callerSocketId) {
      io.to(callerSocketId).emit('call_answered', { answer });
    }
  });

  socket.on('ice_candidate', ({ targetId, candidate }) => {
    const targetSocketId = onlineUsers.get(targetId);
    if (targetSocketId) {
      io.to(targetSocketId).emit('ice_candidate', { candidate });
    }
  });

  socket.on('reject_call', ({ callerId }) => {
    const callerSocketId = onlineUsers.get(callerId);
    if (callerSocketId) {
      io.to(callerSocketId).emit('call_rejected');
    }
  });

  socket.on('end_call', ({ targetId }) => {
    const targetSocketId = onlineUsers.get(targetId);
    if (targetSocketId) {
      io.to(targetSocketId).emit('call_ended');
    }
  });

  socket.on('disconnect', () => {
    for (let [userId, socketId] of onlineUsers.entries()) {
      if (socketId === socket.id) {
        onlineUsers.delete(userId);
        hiddenStatusUsers.delete(userId);
        break;
      }
    }
    broadcastOnlineUsers();
  });
});

const PORT = process.env.PORT || 7860;
server.listen(PORT, '0.0.0.0', () => {
  console.log(`🚀 سێرڤەر کاردەکات لەسەر پۆرتی ${PORT}`);
});
