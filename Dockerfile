FROM node:18-slim

WORKDIR /app

COPY package*.json ./
RUN npm install --production

COPY . .

RUN mkdir -p uploads && chmod -R 777 uploads

ENV PORT=7860
EXPOSE 7860

CMD ["npm", "start"]