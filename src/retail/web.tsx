import React from "react";
import { createRoot } from "react-dom/client";
import { openTaskPage } from "../web/taskUsage";
import { Warehouse } from "../warehouse/Warehouse";
openTaskPage("retail");
const root = document.getElementById("retail");
if (root)
  createRoot(root).render(
    <Warehouse retail language={document.documentElement.lang || "en"} />,
  );
