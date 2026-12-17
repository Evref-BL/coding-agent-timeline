/** The service, with what it keeps for a second, and deletes a second late, at the second try. */
import service, { Kept as Long } from "../service.ts";

let tries = 0;

export class Kept extends Long {
  protected override msKept = 1000;

  override async alarm(): Promise<void> {
    await scheduler.wait(1000);
    if (++tries === 1) {
      const { storage } = this.ctx;
      const remove = storage.delete.bind(storage);
      storage.delete = () => Promise.reject<never>(new Error("Not now"));
      return super.alarm().finally(() => (storage.delete = remove));
    }
    return super.alarm();
  }
}

export default service;
