// What liqe takes of ts-error: an Error named after its own class. The
// browser bundles take this in ts-error's place, whose code tests typeof
// against "null", a test esbuild warns of in every app that bundles ours.
export class ExtendableError extends Error {
  constructor(message?: string) {
    super(message);
    this.name = new.target.name;
  }
}
