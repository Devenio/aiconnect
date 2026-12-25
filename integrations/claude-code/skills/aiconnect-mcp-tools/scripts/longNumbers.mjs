// The whole numbers of a tool's JSON result that JavaScript cannot hold exactly. A page reads 1234567890123456789 as
// 1234567890123456800, so a model that sends such an id back names another record.

const JSON_STRING = /"(?:[^"\\]|\\.)*"/g;
const JSON_NUMBER = /-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g;
const WHOLE_NUMBER = /^-?\d+$/;

function isJson(text) {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

// The numbers are read from the text itself, since JSON.parse has already rounded them.
export function longNumbers(text) {
  if (!isJson(text)) {
    return [];
  }
  const numbers = text.replace(JSON_STRING, '""').match(JSON_NUMBER) ?? [];
  return [...new Set(numbers.filter((number) => (
    WHOLE_NUMBER.test(number) && !Number.isSafeInteger(Number(number))
  )))];
}
