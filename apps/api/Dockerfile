FROM node:22-alpine

WORKDIR /app

COPY package.json package.json
RUN npm install

COPY tsconfig.json tsconfig.json
COPY src src

RUN npm run build

CMD ["npm", "run", "start"]
