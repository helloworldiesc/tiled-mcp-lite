# No dependencies: the server is plain Node.js and talks MCP over stdio.
FROM node:22-alpine
WORKDIR /app
COPY package.json ./
COPY src ./src
COPY examples ./examples
# Mount your Tiled maps (e.g. -v "$PWD:/maps") and open them with tiled_open_map.
ENTRYPOINT ["node", "src/server.js"]
