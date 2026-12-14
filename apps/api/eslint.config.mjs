import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
    { ignores: ['dist/'] },
    js.configs.recommended,
    ...tseslint.configs.recommended,
    {
        rules: {
            // 한 줄 if에도 중괄호를 쓴다
            curly: ['error', 'all'],
        },
    },
);
