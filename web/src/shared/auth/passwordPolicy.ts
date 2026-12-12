export const MAX_PASSWORD_UTF8_BYTES = 72;

export function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

export function validatePasswordBytes(password: string): string | null {
  if (utf8ByteLength(password) > MAX_PASSWORD_UTF8_BYTES) {
    return "Mật khẩu tối đa 72 byte UTF-8 (tối đa 72 ký tự không dấu hoặc ngắn hơn nếu dùng ký tự có dấu).";
  }
  return null;
}
