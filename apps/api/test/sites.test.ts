import { expect, it } from "vitest";
import { parseSites } from "../src/proxy/sites.js";

it("retrouve chaque site, même dans des blocs imbriqués", () => {
  const proxy = (dial: string) => ({ handler: "reverse_proxy", upstreams: [{ dial }] });
  const nested = { handler: "subroute", routes: [{ handle: [proxy("127.0.0.1:8100")] }, { handle: [{ handler: "file_server" }] }] };
  const config = {
    apps: {
      http: {
        servers: {
          srv0: {
            listen: [":443"],
            routes: [
              { match: [{ host: ["b.example.com"] }], handle: [nested] },
              { match: [{ host: ["a.example.com"] }], handle: [{ handler: "static_response", status_code: 301, headers: { Location: ["https://b.example.com"] } }] },
            ],
          },
          srv1: { listen: [":8080"], routes: [{ handle: [proxy("localhost:3000")] }] },
        },
      },
    },
  };
  expect(parseSites(config)).toEqual([
    { host: ":8080", port: 8080, https: false, dials: ["localhost:3000"], redirect: null, files: false },
    { host: "a.example.com", port: 443, https: true, dials: [], redirect: "https://b.example.com", files: false },
    { host: "b.example.com", port: 443, https: true, dials: ["127.0.0.1:8100"], redirect: null, files: true },
  ]);
  expect(parseSites({})).toEqual([]);
});
