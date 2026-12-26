FROM node:22-slim

WORKDIR /app

# Install dependencies cleanly
COPY package.json ./
RUN npm install --no-audit --no-fund

# Copy project source and build frontend assets + PWA bundle
COPY . .
RUN npm run build

ENV NODE_ENV=production
ENV PORT=3000

EXPOSE 3000

# Runs Express REST API + WebSocket /ws hub + always-live ball simulator (Node 22 native TS stripping)
CMD ["node", "server.ts"]
