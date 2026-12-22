# Admin SPA — multi-stage: vite build → nginx alpine.
#
# Build context = admin/
#   cd admin
#   docker build --build-arg VITE_API_URL=/api \
#                --build-arg VITE_BASE=/admin/ -t fx-admin .
# (origin-relative on purpose: the bundle talks to whatever host served it,
#  so moving domains needs no rebuild)

FROM node:20-alpine AS build
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci || npm install --no-audit --no-fund

COPY . .

# Admin is served under /admin/ on the unified domain
# (your-domain.com/admin/). VITE_BASE drives the prefix
# emitted in index.html asset URLs so they resolve correctly under /admin/.
ARG VITE_BASE=/admin/
ENV VITE_BASE=$VITE_BASE
# Origin-relative default — see the header.
ARG VITE_API_URL=/api
ENV VITE_API_URL=$VITE_API_URL

RUN npm run build

FROM nginx:1.27-alpine
COPY --from=build /app/dist /usr/share/nginx/html
COPY nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE 80
