const { register } = require("node:module");
const { pathToFileURL } = require("node:url");

const hooks = `
export async function resolve(specifier, context, next) {
  try {
    return await next(specifier, context);
  } catch (error) {
    if (specifier.startsWith(".") && !/\\.[a-z]+$/.test(specifier)) {
      return next(specifier + ".ts", context);
    }
    throw error;
  }
}
`;

let registered = false;

module.exports = function registerExtensionlessTs() {
  if (registered) return;
  registered = true;
  register(`data:text/javascript,${encodeURIComponent(hooks)}`, pathToFileURL(__filename));
};
