FROM node:20-slim
WORKDIR /app
COPY package*.json ./
# npm runs postinstall (the Baileys patch) during install; copy that script first.
COPY scripts ./scripts
RUN npm ci --omit=dev
COPY . .
ENV NODE_ENV=production
ENV PORT=3000
EXPOSE 3000
CMD ["npm", "start"]
