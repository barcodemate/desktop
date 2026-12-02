import React from "react";
import { createRoot } from "react-dom/client";
import { openTaskPage } from "../web/taskUsage";
import { HomeLabels } from "./HomeLabels";
openTaskPage("home");
const root = document.getElementById("home-labels");
if (root)
  createRoot(root).render(
    <HomeLabels language={document.documentElement.lang || "en"} />,
  );
