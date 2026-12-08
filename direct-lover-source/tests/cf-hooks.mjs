export async function resolve(spec, ctx, next) {
  if (spec === "cloudflare:sockets") return { url: "data:text/javascript,export%20const%20connect%3D(...a)%3D%3EglobalThis.__connect(...a)%3B", shortCircuit: true };
  return next(spec, ctx);
}
