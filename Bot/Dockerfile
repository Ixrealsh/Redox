FROM node:22-bookworm-slim

WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3200

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY check.mjs server.mjs start.mjs telegram.mjs delivery.mjs assistant.mjs ai-provider.mjs errors.mjs store-client.mjs policies.md ./
COPY kapso.mjs kapso-api.mjs whatsapp.mjs smart.mjs kapso-setup.mjs voice.mjs brain.mjs admin-commands.mjs ./
RUN mkdir -p /app/data && chown node:node /app/data

USER node
EXPOSE 3200
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3200)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["npm", "start"]
