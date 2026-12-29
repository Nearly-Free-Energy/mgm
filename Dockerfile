FROM node:20-alpine AS builder
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
# No deployment-specific build arguments (#46): Supabase URL, anon key,
# cookie name and the application URL are read at request time from the
# container environment (MGM_PUBLIC_SUPABASE_URL, MGM_PUBLIC_SUPABASE_ANON_KEY,
# MGM_PUBLIC_SUPABASE_COOKIE_NAME, MGM_APP_URL), so one image serves any
# installation. See docs/setup.md "Runtime configuration".
# The type check in `npm run build` needs more than Node.js's default heap in
# a container given about 6 GB (#446), so the build sets its own. The
# `Docker image` workflow builds with this same limit, so a build that
# outgrows it fails there first; if the limit changes, change it here only.
ENV NODE_OPTIONS=--max-old-space-size=3072
RUN npm run build

FROM node:20-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static
COPY --from=builder /app/public ./public
EXPOSE 3000
CMD ["node", "server.js"]
