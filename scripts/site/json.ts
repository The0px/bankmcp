const SCRIPT_ESCAPES: Record<string, string> = {
  "<": "\\u003c",
  ">": "\\u003e",
  "&": "\\u0026",
  "\u2028": "\\u2028",
  "\u2029": "\\u2029",
};

export function stringifyForInlineScript(value: unknown, space?: string | number): string {
  const json = JSON.stringify(value, null, space);
  if (json === undefined) throw new TypeError("Value is not JSON-serializable");
  return json.replace(/[<>&\u2028\u2029]/g, (character) => SCRIPT_ESCAPES[character]!);
}
