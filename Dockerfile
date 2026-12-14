FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages packages
COPY services services
COPY apps/site apps/site
RUN npm ci --workspace @traceline/engine --workspace @traceline/site --include-workspace-root
RUN npm run build --workspace @traceline/engine --workspace @traceline/site
RUN npm prune --omit=dev --workspace @traceline/engine --include-workspace-root

FROM node:24-slim
ENV NODE_ENV=production
WORKDIR /app/services/engine
COPY --from=build /app/node_modules /app/node_modules
COPY --from=build /app/packages /app/packages
COPY --from=build /app/services/engine/package.json ./
COPY --from=build /app/services/engine/node_modules ./node_modules
COPY --from=build /app/services/engine/dist ./dist
COPY --from=build /app/services/engine/drizzle ./drizzle
COPY --from=build /app/services/engine/public ./public
USER node
CMD ["node", "--enable-source-maps", "dist/index.js"]
