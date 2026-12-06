// What the page uses of the browser that TypeScript's DOM types do not have
// yet: the File System Access API's save picker, where the browser has one.
interface Window {
  showSaveFilePicker?(options?: object): Promise<FileSystemFileHandle>;
}
declare function showSaveFilePicker(options?: object): Promise<FileSystemFileHandle>;
