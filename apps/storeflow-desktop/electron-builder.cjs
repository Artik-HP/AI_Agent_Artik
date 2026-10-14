const { brand } = require("./dist/main/shared/brand.js");
module.exports = {
  appId: brand.appId,
  productName: brand.fullName,
  extraMetadata: { version: brand.version, author: brand.developer },
  directories: { output: "release" },
  files: [
    "dist/**/*",
    "assets/**/*",
    "package.json",
    "README.md",
    "docs/THIRD_PARTY_LICENSES.md",
    "docs/THIRD_PARTY_NOTICES.txt",
  ],
  asar: true,
  npmRebuild: false,
  win: {
    icon: brand.icon,
    target: ["nsis", "portable"],
    signExecutable: false,
  },
  nsis: {
    oneClick: false,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    deleteAppDataOnUninstall: false,
    artifactName: "StoreFlow-Setup-${version}.exe",
  },
  portable: { artifactName: "StoreFlow-Portable-${version}.exe" },
};
