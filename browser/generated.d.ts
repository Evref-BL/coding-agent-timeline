declare module "cat:core" {
  export function createCore(environment: import("./environment.ts").Environment): import("./contracts.ts").Core;
}
declare module "cat:shell" {
  export const shell: string;
  export const style: string;
}
declare module "cat:template" {
  export const packedTemplate: string;
  export const policy: string;
}
