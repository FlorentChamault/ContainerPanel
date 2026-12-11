const http = require("node:http");

const port = process.env.PORT || 3000;

http
  .createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end("<h1>Projet Node.js créé via ContainerPanel</h1><p>Remplacez app/index.js par votre application.</p>");
  })
  .listen(port, () => console.log(`listening on ${port}`));
