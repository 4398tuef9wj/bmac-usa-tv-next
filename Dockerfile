FROM node:24-alpine
RUN apk add --no-cache ffmpeg
WORKDIR /app
COPY --chown=node:node catalog ./catalog
COPY --chown=node:node stream ./stream
COPY --chown=node:node server/package.json server/package.json
COPY --chown=node:node server/fixes.json server/fixes.json
COPY --chown=node:node server/noads-images server/noads-images
COPY --chown=node:node server/noads-cover server/noads-cover
# The "Be right back" video. Takes about 10 minutes, once.
RUN [ -f server/noads-cover/a44100-2.m4a ] || sh server/noads-images/render.sh server/noads-images server/noads-cover
COPY --chown=node:node server/src server/src
RUN mkdir -p /data && chown node:node /data
USER node
ENV NODE_ENV=production DATA_DIR=/data PORT=7010
EXPOSE 7010
HEALTHCHECK --interval=60s --timeout=5s --start-period=60s CMD wget -qO- http://127.0.0.1:7010/health | grep -q '"ok":true' || exit 1
CMD ["node", "server/src/index.js"]
