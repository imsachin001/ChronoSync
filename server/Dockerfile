FROM node:22

WORKDIR /app

COPY package*.json ./
RUN npm ci --include=dev

COPY . .
RUN npm run prisma:generate

ENV NODE_ENV=production

EXPOSE 5000

CMD ["node", "server.js"]