import React from "react";
import { createRoot } from "react-dom/client";
import { openTaskPage } from "../web/taskUsage";
import { Warehouse } from "../warehouse/Warehouse";
openTaskPage("shopify");
const root = document.getElementById("shopify");
if (root) {
  // The page arrives with its title and summary in the visitor's language.
  const heading = root.querySelector("h1")?.textContent || undefined,
    description = root.querySelector("p")?.textContent || undefined;
  createRoot(root).render(
    <Warehouse
      shopify
      heading={heading}
      description={description}
      language={document.documentElement.lang || "en"}
    />,
  );
}
