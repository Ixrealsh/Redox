FROM node:22-bookworm-slim

WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3200

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# Every bot module plus the store policies, so a new module can't be left out of the image.
COPY *.mjs policies.md ./
RUN mkdir -p /app/data /var/data && chown node:node /app/data /var/data

EXPOSE 3200
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3200)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# A hosted disk (Render: /var/data) can arrive owned by root. Starting as root only long enough to hand
# the data folders to the node user, then running the bot as node, works with either kind of disk.
CMD ["sh", "-c", "if [ \"$(id -u)\" = 0 ]; then chown node:node /var/data /app/data; exec setpriv --reuid=node --regid=node --init-groups node start.mjs; fi; exec node start.mjs"]
