# Moyi — site vitrine + API (Node.js, sans dépendance)
# Build statique, image non-root, s'attend à un proxy devant (Cloudflare/Traefik).
FROM node:22-alpine

WORKDIR /app

# Dépendances d'abord (meilleure mise en cache des couches).
COPY package*.json ./
RUN npm ci --omit=dev

# Code source, configuration du site et construction de dist/.
COPY build.js package.json ./
COPY site.config.json ./
COPY src ./src
COPY scripts ./scripts
COPY server ./server
RUN node build.js

# Préparer le dossier des données pour l'utilisateur non-root.
# Si un volume est monté ici (Dokploy), il doit appartenir à l'UID 1000 :
#   sudo chown 1000:1000 /chemin/du/volume
RUN mkdir -p /var/lib/moyi-ia-local && chown node:node /var/lib/moyi-ia-local

# Lancer avec un utilisateur non-root (« node », UID 1000).
USER node

# Le volume /var/lib/moyi-ia-local doit exister et être accessible par l'UID 1000
# (demandes.jsonl, outbox.jsonl, orders.jsonl).
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    SERVE_STATIC=1 \
    DATA_DIR=/var/lib/moyi-ia-local
VOLUME ["/var/lib/moyi-ia-local"]

EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health',{signal:AbortSignal.timeout(2000)}).then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
CMD ["node", "server/server.js"]