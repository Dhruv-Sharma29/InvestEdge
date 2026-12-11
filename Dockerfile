# Production image: C++ engine + Node API + built React UI in one container.
# Build stage: the full node image already has g++ and make.
FROM node:24 AS build
WORKDIR /app

COPY engine/ engine/
RUN make -C engine test build/investedge-engine

COPY frontend/package.json frontend/package-lock.json frontend/
RUN npm --prefix frontend ci
COPY frontend/ frontend/
RUN npm --prefix frontend run build

COPY backend/package.json backend/package-lock.json backend/
RUN npm --prefix backend ci --omit=dev

# Runtime stage: same Debian release as the build stage, so the engine's libstdc++ matches.
FROM node:24-slim
# Chromium renders the one-click report PDF (backend/src/pdf.ts). It adds about 740 MB to the image; without
# it the PDF route answers 503 and the browser's Save as PDF still works.
RUN apt-get update && apt-get install -y --no-install-recommends chromium \
  && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production PORT=5055 PDF_CHROME_PATH=/usr/bin/chromium
WORKDIR /app
COPY --from=build /app/engine/build/investedge-engine engine/build/investedge-engine
COPY --from=build /app/frontend/dist frontend/dist
COPY --from=build /app/backend/node_modules backend/node_modules
COPY backend/package.json backend/
COPY backend/src backend/src
COPY backend/db backend/db
COPY backend/data backend/data

USER node
WORKDIR /app/backend
EXPOSE 5055
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD node -e "fetch('http://127.0.0.1:5055/api/v1/health').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
CMD ["node", "src/server.ts"]
