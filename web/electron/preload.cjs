const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("desktopAuth", {
  googleSignIn: (options) =>
    ipcRenderer.invoke("auth:google-sign-in", {
      clientId: typeof options?.clientId === "string" ? options.clientId : "",
      nonce: typeof options?.nonce === "string" ? options.nonce : ""
    })
});
