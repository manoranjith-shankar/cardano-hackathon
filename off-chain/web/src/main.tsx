import { createRoot } from "react-dom/client";
import App from "./App";
import Issuer from "./Issuer";
import Learn from "./Learn";
import "../styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("Missing React root.");
const pathname = window.location.pathname;
const searchParams = new URLSearchParams(window.location.search);
const page = /^\/learn\/?$/.test(pathname)
  ? <Learn />
  : /^\/issuer\/?$/.test(pathname) || searchParams.get("app") === "issuer"
    ? <Issuer />
    : <App />;
createRoot(root).render(page);
