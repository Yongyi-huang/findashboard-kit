/** @type {import('stylelint').Config} */
export default {
  extends: 'stylelint-config-standard',
  rules: {
    'at-rule-no-unknown': [
      true,
      {
        ignoreAtRules: ['tailwind', 'apply', 'layer', 'theme', 'custom-variant'],
      },
    ],
    'hue-degree-notation': null,
    'import-notation': null,
    'lightness-notation': null,
    'rule-empty-line-before': null,
    'value-keyword-case': null,

    // Tailwind 任意值类名（如 .bg-\[\#0a0e17\]）不是 kebab-case，
    // 规则按普通类名判定会全部误报。Tailwind 项目必须关掉。
    'selector-class-pattern': null,

    // @apply 的参数是 Tailwind 工具类（border-border、outline-ring/50 等），
    // stylelint 解析不了这种自定义语法，属误报。
    'at-rule-prelude-no-invalid': null,
  },
};
