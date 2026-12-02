import React from "react";
import { createRoot } from "react-dom/client";
import { openTaskPage } from "../web/taskUsage";
import { Warehouse } from "./Warehouse";
openTaskPage("warehouse");
const root = document.getElementById("warehouse");
if (root)
  createRoot(root).render(
    <Warehouse language={document.documentElement.lang || "en"} />,
  );
