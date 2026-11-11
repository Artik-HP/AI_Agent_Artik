/** Вычисляет арифметику разбором токенов, без исполнения строк как JavaScript. */
export function evaluateArithmetic(source) {
  if (source.length > 1000) throw new Error("Слишком длинное выражение");
  if (/\+\+|--/.test(source)) throw new Error("Некорректный оператор");
  const tokens = source.match(/(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|\*\*|[()+\-*/%]|\S/g) || [];
  let position = 0;
  function atom(depth = 0) {
    if (depth > 100) throw new Error("Слишком много скобок");
    const token = tokens[position++];
    if (token === "+" || token === "-") {
      const value = atom(depth + 1);
      if (tokens[position] === "**") throw new Error("Основание со знаком нужно взять в скобки");
      return (token === "-" ? -1 : 1) * value;
    }
    if (token === "(") {
      const result = expression(0, depth + 1);
      if (tokens[position++] !== ")") throw new Error("Не закрыта скобка");
      return result;
    }
    if (!token || !/^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(token)) throw new Error("Ожидалось число");
    return Number(token);
  }
  const precedence = { "+": 1, "-": 1, "*": 2, "/": 2, "%": 2, "**": 3 };
  function expression(minimum = 0, depth = 0) {
    let left = atom(depth);
    while ((precedence[tokens[position]] || 0) > minimum) {
      const op = tokens[position++];
      const right = expression(precedence[op] - (op === "**" ? 1 : 0), depth + 1);
      if (op === "+") left += right;
      else if (op === "-") left -= right;
      else if (op === "*") left *= right;
      else if (op === "/") left /= right;
      else if (op === "%") left %= right;
      else left **= right;
    }
    return left;
  }
  const result = expression();
  if (position !== tokens.length) throw new Error("Лишний токен");
  return result;
}
