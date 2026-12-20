FROM node:22-alpine

WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .

# Mount a persistent volume here in production so accounts, progress and uploads survive deploys.
ENV QUIZZY_DATA=/var/lib/quizzy
EXPOSE 3000
CMD ["node", "server.js"]
