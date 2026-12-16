// Integration tests provide their own mock gateway and temporary data store.
import {startServer} from "../server.mjs";
if (!process.env.DATA_DIR || process.env.HOST !== "127.0.0.1") throw Error("Isolated fixture required");
startServer();
