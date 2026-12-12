import { describe, expect, it } from "vitest";
import { listPorts, parseDockerPorts, parseSockets, parseUfw, ruleCovers, ufwExposure } from "../src/system/firewall.js";

const UFW = `## ufw
Status: active
Logging: on (low)
Default: deny (incoming), allow (outgoing), deny (routed)
New profiles: skip

To                         Action      From
--                         ------      ----
22/tcp (OpenSSH)           LIMIT IN    Anywhere                   # SSH
80,443/tcp                 ALLOW IN    Anywhere
3306/tcp                   ALLOW IN    203.0.113.7
5000:5010/tcp              DENY IN     Anywhere
25/tcp                     ALLOW OUT   Anywhere
22/tcp (OpenSSH (v6))      LIMIT IN    Anywhere (v6)              # SSH
`;
const ufw = parseUfw(UFW);

describe("règles UFW", () => {
  it("lit l'état, la politique et les règles", () => {
    expect(ufw).toMatchObject({ ufw: "active", defaultIncoming: "deny" });
    expect(ufw.rules).toHaveLength(6);
    expect(ufw.rules[0]).toEqual({ to: "22/tcp (OpenSSH)", action: "LIMIT IN", from: "Anywhere", comment: "SSH" });
    expect(ufw.rules[2]).toMatchObject({ from: "203.0.113.7", comment: null });
  });

  it("distingue inactif et non installé", () => {
    expect(parseUfw("## ufw\nStatus: inactive\n").ufw).toBe("inactive");
    expect(parseUfw("## ufw\nabsent\n").ufw).toBe("absent");
  });

  it("reconnaît les ports visés", () => {
    expect(ruleCovers("80,443/tcp", 443, "tcp")).toBe(true);
    expect(ruleCovers("80,443/tcp", 443, "udp")).toBe(false);
    expect(ruleCovers("5000:5010/tcp", 5005, "tcp")).toBe(true);
    expect(ruleCovers("22", 22, "udp")).toBe(true);
    expect(ruleCovers("10.0.0.1 22/tcp on eth0", 22, "tcp")).toBe(true);
    expect(ruleCovers("Anywhere", 9999, "tcp")).toBe(true);
    expect(ruleCovers("2222/tcp", 22, "tcp")).toBe(false);
  });

  it("en déduit qui peut entrer", () => {
    const of = (port: number) => ufwExposure(port, "tcp", ufw);
    expect([of(22), of(443), of(3306), of(5005), of(25), of(8080)]).toEqual(["public", "public", "restricted", "blocked", "blocked", "blocked"]);
    expect(ufwExposure(8080, "tcp", { ufw: "inactive", defaultIncoming: null, rules: [] })).toBe("public");
  });
});

describe("ports à l'écoute", () => {
  const sockets = parseSockets(
    [
      'tcp   LISTEN 0      128          0.0.0.0:22         0.0.0.0:*    users:(("sshd",pid=1,fd=3))',
      'tcp   LISTEN 0      4096       127.0.0.1:3000       0.0.0.0:*    users:(("node",pid=2,fd=3))',
      'tcp   LISTEN 0      4096   127.0.0.53%lo:53         0.0.0.0:*    users:(("systemd-resolve",pid=3,fd=3))',
      'udp   UNCONN 0      0              [::]:443            [::]:*    users:(("caddy",pid=4,fd=3))',
      'tcp   LISTEN 0      4096               *:443              *:*    users:(("caddy",pid=4,fd=4))',
      "",
    ].join("\n"),
  );

  it("lit ss", () => {
    expect(sockets.map((s) => `${s.protocol} ${s.address} ${s.port} ${s.owner}`)).toEqual([
      "tcp 0.0.0.0 22 sshd",
      "tcp 127.0.0.1 3000 node",
      "tcp 127.0.0.53 53 systemd-resolve",
      "udp :: 443 caddy",
      "tcp 0.0.0.0 443 caddy",
    ]);
  });

  it("lit les ports publiés par Docker", () => {
    const ports = parseDockerPorts("db", "127.0.0.1:8080->80/tcp, 0.0.0.0:6000-6002->6000-6002/udp, 5432/tcp");
    expect(ports.map((p) => `${p.address}:${p.port}/${p.protocol}`)).toEqual(["127.0.0.1:8080/tcp", "0.0.0.0:6000/udp", "0.0.0.0:6001/udp", "0.0.0.0:6002/udp"]);
    expect(parseDockerPorts("x", "")).toEqual([]);
  });

  it("signale qu'un port Docker échappe à UFW", () => {
    const ports = listPorts([...parseDockerPorts("redis", "0.0.0.0:6379->6379/tcp, [::]:6379->6379/tcp"), ...sockets], ufw);
    const of = (key: string) => ports.find((p) => `${p.protocol}/${p.port}` === key);
    expect(of("tcp/6379")).toEqual({ port: 6379, protocol: "tcp", addresses: ["0.0.0.0", "::"], owner: "redis", docker: true, exposure: "public" });
    expect(of("tcp/3000")?.exposure).toBe("local");
    expect(of("udp/443")?.exposure).toBe("blocked");
    expect(ports[0].exposure).toBe("public");
  });
});
