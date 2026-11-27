import React from "react";
import { createRoot } from "react-dom/client";
import "../home/home.css";
import "./designer.css";
import { Designer } from "./Designer";
const root = document.getElementById("designer");
if (root)
  createRoot(root).render(
    <Designer language={document.documentElement.lang || "en"} />,
  );
