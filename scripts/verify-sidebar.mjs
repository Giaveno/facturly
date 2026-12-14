import config from "../vitest.config.ts";

const sidebarConfig = {
  ...config,
  esbuild: { jsx: "automatic" },
  test: {
    ...config.test,
    include: [
      "src/app/(app)/sidebar-presentation.test.tsx",
      "src/app/(app)/app-navigation.test.ts",
    ],
  },
};

export default sidebarConfig;
