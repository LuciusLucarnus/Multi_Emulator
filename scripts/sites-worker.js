// Cloudflare Worker for the hosted PolyCore preview: serves the static build in dist/.
export default {
  async fetch(request, env) {
    return env.ASSETS.fetch(request);
  },
};
