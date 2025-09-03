FROM node:22-alpine

WORKDIR /app

COPY package.json tsconfig.json next.config.js ./
RUN npm install --no-package-lock

COPY src ./src
COPY scripts ./scripts

RUN npm run build

EXPOSE 3000 4100

CMD ["npm", "run", "dev"]
