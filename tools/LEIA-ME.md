# Como atualizar o tailwind.css

O site não usa mais o Tailwind pelo CDN (que compilava o CSS no navegador a cada acesso).
O `tailwind.css` já vem pronto. **Só é preciso regerá-lo se você usar uma classe Tailwind nova**
em `index.html`, `admin.html` ou `app.js` (por exemplo, trocar `p-3` por `p-5`).

1. Instale o Node.js (https://nodejs.org).
2. Na pasta do projeto, uma única vez:  `npm install tailwindcss@4`
3. Para regerar:  `node tools/gerar-tailwind.js`
4. Envie o `tailwind.css` novo para o GitHub.

As cores (slate, brand, sky, emerald, red, amber) apontam para variáveis do `theme.css`.
Para mudar a paleta, edite as variáveis no começo do `theme.css`.
