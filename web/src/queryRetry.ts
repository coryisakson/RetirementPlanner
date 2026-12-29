import { ApiError } from "./api";

/** The app's query retry rule: the library's default of three tries, except when the server
 * refused the request (a 4xx: a deleted plan, invalid inputs), which will not change by asking
 * again. */
export function retryUnlessNotFound(failures: number, error: unknown): boolean {
  return !(error instanceof ApiError && error.status >= 400 && error.status < 500) && failures < 3;
}
