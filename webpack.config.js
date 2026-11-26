const path = require("path");
const webpack = require("webpack");
const HtmlWebpackPlugin = require("html-webpack-plugin");
const CopyWebpackPlugin = require("copy-webpack-plugin");
module.exports = async (_env, argv) => {
  const isDev = argv.mode === "development";
  const engine = _env?.engine || process.env.PHISHARG_ANALYZER_ENGINE || (isDev ? "xgboost" : "hybrid");
  if (!["xgboost", "hybrid"].includes(engine)) throw new Error("PHISHARG_ANALYZER_ENGINE debe ser xgboost o hybrid");

  return {
    entry: {
      taskpane: path.resolve(__dirname, "src/taskpane/taskpane.tsx"),
    },
    output: {
      path: path.resolve(__dirname, "dist"),
      clean: true,
      filename: "[name].bundle.js",
      publicPath: "/",
    },
    devtool: isDev ? "source-map" : false,
    resolve: {
      extensions: [".ts", ".tsx", ".js"],
    },
    module: {
      rules: [
        {
          test: /\.tsx?$/,
          use: "ts-loader",
          exclude: /node_modules/,
        },
        {
          test: /\.css$/,
          use: ["style-loader", "css-loader", "postcss-loader"],
        },
        {
          test: /\.(png|jpg|jpeg|gif|svg)$/i,
          type: "asset/resource",
        },
      ],
    },
    plugins: [
      new webpack.DefinePlugin({ __LOCAL_DEV__: JSON.stringify(isDev), __ANALYZER_ENGINE__: JSON.stringify(engine) }),
      new HtmlWebpackPlugin({
        title: engine === "xgboost" ? "PhishARG XGBoost" : "PhishARG Hybrid",
        filename: "taskpane.html",
        template: path.resolve(__dirname, "src/taskpane/taskpane.html"),
        chunks: ["taskpane"],
      }),
      new CopyWebpackPlugin({
        patterns: [
          { from: "manifest.xml", to: "manifest.xml", transform: (content) => engine === "xgboost"
            ? content.toString().replaceAll("PhishARG Hybrid Piloto", "PhishARG XGBoost")
                .replace("análisis de phishing híbrido con explicabilidad (XAI)", "análisis de phishing con XGBoost y contexto bancario")
            : content },
          { from: "assets", to: "assets" },
        ],
      }),
    ],
    devServer: {
      port: 3000,
      hot: true,
      headers: {
        "Access-Control-Allow-Origin": "*",
      },
      server: "https",
      proxy: [
        {
          context: ["/api"],
          target: "http://127.0.0.1:8001",
          changeOrigin: true,
          headers: { "X-API-Key": process.env.API_KEY || "PHISHARG_DEV_KEY_123" },
        },
      ],
    },
  };
};
