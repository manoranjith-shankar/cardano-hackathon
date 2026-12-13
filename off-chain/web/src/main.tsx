import { createRoot } from "react-dom/client";
import Issuer from "./Issuer";
import "../styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("Missing React root.");
createRoot(root).render(<Issuer />);
