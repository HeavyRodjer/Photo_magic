let until = 0;
/** A photo is being taken: the cleaning of the previous one waits, or the frames come late. 0 lets it go on. */
export const hold = (ms: number) => { until = ms && Date.now() + ms; };
/** Between two steps of long work: the screen keeps moving, and a shot goes first */
export async function rest() {
  do await new Promise((r) => setTimeout(r, Date.now() < until ? 60 : 0)); while (Date.now() < until);
}
