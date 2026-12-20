"use strict";
// Number formatting matching Qt's QString::number.

/** QString::number(double) — C's %g with 6 significant digits. */
function g(x, prec = 6) {
  x = Number(x);
  if (!Number.isFinite(x)) return String(x);
  if (x === 0) return "0";
  const [mant, expStr] = x.toExponential(prec - 1).split("e");
  const exp = Number(expStr);
  if (exp < -4 || exp >= prec) {
    let m = mant.includes(".") ? mant.replace(/0+$/, "").replace(/\.$/, "") : mant;
    return `${m}e${exp < 0 ? "-" : "+"}${String(Math.abs(exp)).padStart(2, "0")}`;
  }
  let s = x.toFixed(Math.max(0, prec - 1 - exp));
  if (s.includes(".")) s = s.replace(/0+$/, "").replace(/\.$/, "");
  return s;
}

/** QString::number(double, 'g', 15) — used by Tiled's JSON writer. */
const g15 = (x) => g(x, 15);

module.exports = { g, g15 };
