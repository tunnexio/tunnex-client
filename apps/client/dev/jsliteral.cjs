// Turns a value into a JavaScript literal that is safe to paste into code
// passed to webContents.executeJavaScript (or an inline <script>).
// JSON.stringify alone leaves <, >, &, / and U+2028/U+2029 unescaped.
const UNSAFE = {
  "<": "\\u003C",
  ">": "\\u003E",
  "&": "\\u0026",
  "/": "\\u002F",
  "\u2028": "\\u2028",
  "\u2029": "\\u2029",
};
function escapeUnsafeChars(source) {
  return source.replace(/[<>&/\u2028\u2029]/g, (ch) => UNSAFE[ch]);
}
function jsLiteral(value) {
  const json = JSON.stringify(value);
  if (typeof json !== "string")
    throw TypeError("jsLiteral: value has no JSON form");
  return escapeUnsafeChars(json);
}
module.exports = { jsLiteral };
