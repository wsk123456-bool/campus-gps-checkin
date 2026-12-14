"use strict";

const serverless = require("serverless-http");
const { server } = require("../../server");

const handler = serverless(server, {
  binary: false,
});

exports.handler = async (event, context) => {
  const path = String(event.path || "/api");
  if (path.startsWith("/.netlify/functions/api")) {
    event.path = path.replace("/.netlify/functions/api", "/api");
  }
  return handler(event, context);
};
