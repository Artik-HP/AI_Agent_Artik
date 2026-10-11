import dns from "node:dns/promises";
import { isIP } from "node:net";
import { Agent } from "undici";

/** Разрешены публичные IPv4 и глобальные IPv6; локальные и служебные сети закрыты. */
export function isPublicAddress(address) {
  if (isIP(address) === 4) {
    const [a, b, c] = address.split(".").map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)))) ||
      (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
      (a === 203 && b === 0 && c === 113));
  }
  if (isIP(address) === 6) {
    const first = Number.parseInt(address.split(":")[0], 16);
    return first >= 0x2000 && first <= 0x3fff && first !== 0x2002 &&
      !/^2001:(?:0{1,4}|0?db8):/i.test(address);
  }
  return false;
}

/** Проверяет DNS и закрепляет проверенный адрес для самого HTTP-соединения. */
export async function publicUrlDispatcher(url) {
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("Можно читать только публичные HTTP/HTTPS-страницы без логина в URL.");
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = isIP(host)
    ? [{ address: host, family: isIP(host) }]
    : await dns.lookup(host, { all: true });
  if (!addresses.length || addresses.some(item => !isPublicAddress(item.address))) {
    throw new Error("Нельзя открывать локальные, частные и служебные сетевые адреса.");
  }
  return new Agent({
    connect: {
      lookup(_hostname, options, callback) {
        if (options.all) callback(null, addresses);
        else callback(null, addresses[0].address, addresses[0].family);
      }
    }
  });
}
