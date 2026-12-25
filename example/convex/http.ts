import { httpRouter } from "convex/server";
import { registerRenewalSignIn } from "./renewalChange/http";
import { registerStripeRoutes } from "./stripe/http";
const http = httpRouter();
registerStripeRoutes(http);
registerRenewalSignIn(http);
export default http;
