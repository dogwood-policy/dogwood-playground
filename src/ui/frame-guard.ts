// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// Refuse to run inside a frame (clickjacking defence). The CSP directive
// `frame-ancestors 'none'` would do this, but browsers ignore it in a <meta>
// tag and GitHub Pages cannot send it as a header. A frame that sandboxes
// scripts away cannot run the playground at all, so there is nothing to abuse.

export function refuseFraming(): boolean {
  let framed: boolean;
  try {
    framed = window.self !== window.top;
  } catch {
    framed = true; // access to `top` denied: cross-origin frame
  }
  if (!framed) return false;
  const link = document.createElement("a");
  link.href = location.href;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent = "Open the Dogwood Playground in its own tab";
  const message = document.createElement("p");
  message.append("For your safety the playground does not run inside other pages. ", link, ".");
  message.style.cssText = "font: 15px/1.5 system-ui, sans-serif; margin: 2rem; max-width: 40rem;";
  document.body.replaceChildren(message);
  return true;
}
