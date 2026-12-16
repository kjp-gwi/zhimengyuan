import { createHash, timingSafeEqual } from "node:crypto";

const digest = value => createHash("sha256").update(value).digest();
const verified = new WeakSet();
export function localOwner(req) {
  return verified.has(req);
}

export function localAccess(password) {
  if (!password || password.length < 20) throw Error("Run npm run setup or set ZHIMENGYUAN_PASSWORD (20+ characters)");
  const expected = digest("Basic " + Buffer.from("garden:" + password).toString("base64"));
  return (req, res) => {
    const host = req.headers.host;
    const port = req.socket.localPort;
    const site = req.headers["sec-fetch-site"];
    if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(host)
        || (req.headers.origin && req.headers.origin !== "http://" + host)
        || (site && !["same-origin","none"].includes(site))) {
      res.writeHead(403).end();
      return false;
    }
    if (!timingSafeEqual(expected, digest(req.headers.authorization || ""))) {
      res.writeHead(401, {"WWW-Authenticate": 'Basic realm="Zhimengyuan"', "Cache-Control":"no-store"}).end();
      return false;
    }
    verified.add(req);
    return true;
  };
}
