# FBT Deck Mobile

Um Stream Deck no celular que usa plugins de Stream Decks convencionais (formato `.sdPlugin` do SDK da Elgato).

Quem roda os plugins é o PC, do mesmo jeito que o software oficial faria. O celular só mostra as teclas e envia os toques por WebSocket. Você pode usar o celular de dois jeitos:

- **pelo navegador**, abrindo o endereço do PC, sem instalar nada;
- **pelo app Android (APK)**, que acha o PC sozinho na rede, abre em tela cheia, mantém a tela ligada e vibra a cada toque.

```
[Plugins .sdPlugin] ⇄ WebSocket local (protocolo do SDK Elgato)
        ⇅
[host no PC]  ── perfis, páginas, Property Inspector
        ⇅  Wi-Fi: HTTP + WebSocket (token) / UDP 3901 para descoberta
[celular: navegador ou app Android]
```

## Pastas

| Pasta | O que tem |
|---|---|
| `host/` | Host do PC: Node.js puro, **sem dependências**, com uso de RAM em torno de 50 MB |
| `windows/` | App da bandeja (`FBTDeck.exe`), Fabeta Atalhos (`FabetaAtalhos.cs`), ícone e script do instalador (Inno Setup) |
| `android/` | App Android em Java puro (WebView), sem bibliotecas extras |
| `.github/workflows/` | Gera o instalador do Windows e o APK, e testa o host, a cada push |

## Instalando no PC (Windows 10/11)

1. Baixe o **FBT-Deck-Mobile-Setup.exe**: na página de **Releases**, ou em **Actions → Instalador Windows → Artifacts**.
2. Dê dois cliques no instalador e avance. Não precisa instalar mais nada: o Node vai embutido e o firewall é configurado sozinho.
3. Pronto. O FBT Deck fica como um **ícone perto do relógio**. Na primeira vez, ele abre a configuração no navegador.

No ícone da bandeja você encontra:

- **Abrir configuração** (ou dois cliques no ícone): para montar as páginas, escolher a ação de cada tecla e ajustar cada ação.
- **No celular / PIN:** o endereço e o código para conectar o celular. Clique no endereço para copiá-lo.
- **Abrir pasta de plugins:** copie para lá as pastas `*.sdPlugin` e clique em *Recarregar plugins* na configuração.
- **Iniciar com o Windows**, **Reiniciar**, **Ver log** e **Sair**.

A opção **Iniciar com o Windows** também fica no topo da página de configuração. As duas mudam a mesma configuração, então ficam sempre iguais.

Os dados (perfil, PIN e plugins seus) ficam em `%APPDATA%\FBT Deck Mobile` e são mantidos nas atualizações. Para atualizar, basta rodar o instalador novo por cima.

### Plugins incluídos

O **Fabeta OBS Plugin** já vem instalado com o FBT Deck. Ele traz 17 ações para controlar o OBS Studio: buffer de repetição, gravação, live, cenas, fontes, áudios, transições, modo estúdio, atalhos e criação de fontes. Ele aparece direto na aba Ações e em Meus plugins, com a etiqueta *incluído no FBT Deck*.

- **No OBS:** vá em Ferramentas → Configurações do Servidor WebSocket → Ativar (porta 4455; a senha é opcional). No FBT Deck, abra a configuração de qualquer botão do plugin, vá em "Conexão com o OBS" e clique em **Salvar e conectar**.
- A ação **Atalho do Windows (Teclado)** usa o **Fabeta Atalhos**, que vem dentro da pasta do plugin (`atalhos/FabetaAtalhos.exe`). O FBT Deck abre esse programa sozinho quando um botão usa o plugin e fecha junto com ele. Por segurança, ele só aceita pedidos do próprio FBT Deck: sites abertos no navegador não conseguem apertar teclas. O código está em `windows/FabetaAtalhos.cs` e é compilado e testado pelo GitHub.
- Se uma versão antiga do Fabeta Atalhos (`fabeta-atalhos.exe`) estiver aberta, ela ocupa a porta 47600 e a versão nova não consegue abrir. Feche a antiga e tire ela da inicialização do Windows.
- Se você colocar uma versão mais nova do plugin em Meus plugins (Abrir pasta), ela tem prioridade sobre a incluída.

Os plugins incluídos ficam em `host/bundled-plugins/`. O `css/sdpi.css` do Fabeta OBS Plugin vem do SDK do Stream Deck da Elgato (licença MIT).

### Plugins da Elgato, Mirabox, Ulanzi e outros (aba "Outros plugins")

Ao abrir, o FBT Deck procura sozinho as pastas de plugins de outros softwares de Stream Deck instalados no PC (Elgato Stream Deck, Mirabox Stream Dock, Ulanzi Studio, AJAZZ...). Eles aparecem na aba **Outros plugins**, à direita da configuração, separados por software e com uma busca por nome.

A aba **Ações** mostra só os seus plugins e os que você escolher aqui. Cada plugin tem dois botões:

- **Usar:** o plugin aparece na aba Ações, usado direto da pasta do outro programa, sem copiar nada. Clique de novo (**✓ Usando**) para deixar de usar.
- **Copiar:** traz o plugin para a pasta do FBT Deck. Ele passa a aparecer em **Meus plugins** e continua funcionando mesmo se você desinstalar o outro programa.

Em cada software também há os botões **Usar todos**, **Não usar nenhum** e **Copiar todos**.

Usar direto da pasta não estraga nada, porque o FBT Deck só lê os arquivos. O único conflito acontece se o outro programa estiver **aberto ao mesmo tempo**: aí o mesmo plugin roda duas vezes. A aba avisa quando detecta isso.

Na atualização da versão 0.4, os plugins que algum botão já usa ficam marcados como "Usar" sozinhos, para nada quebrar. Os outros ficam desmarcados.

Plugins no formato próprio da Ulanzi (`.ulanziPlugin`) são listados, mas ainda não rodam.

### Gerenciar plugins (aba "Meus plugins")

A aba mostra todos os plugins que aparecem na aba Ações, com a versão e em quantos botões cada um é usado:

- **Plugins do FBT Deck** (copiados ou instalados na pasta dele): o botão **Apagar** fecha o plugin e apaga a pasta dele, com confirmação, e avisa se algum botão vai ficar sem ação.
- **Plugins emprestados** (marcados como "Usar" em Outros plugins): têm a etiqueta *emprestado · Elgato/Mirabox/...* e o botão **Remover**, que só tira o plugin da aba Ações. **Nada é apagado:** o plugin continua intacto na pasta do outro programa, e dá para usar de novo quando quiser.

**Instalar plugin…** instala um plugin que você baixou: escolha o arquivo `.streamDeckPlugin` ou `.zip` (ou arraste o arquivo para a aba). O FBT Deck descompacta na pasta dele e o plugin já aparece na aba Ações. Instalar de novo um plugin que já existe atualiza a versão. Os botões **Abrir pasta** e **Recarregar** continuam servindo para instalar à mão.

### Loja e plugins baixados

A aba **Loja** mostra os plugins gratuitos de código aberto do catálogo [OpenAction](https://github.com/OpenActionAPI/plugins), a mesma loja do OpenDeck. Dá para buscar pelo nome, e o botão **Instalar** baixa a última versão direto das Releases do GitHub do autor. Os plugins de suporte a aparelhos do catálogo não aparecem, porque não servem para o celular. Os plugins feitos só para o OpenDeck aparecem no filtro "OpenDeck" e podem não funcionar.

Na mesma aba tem um atalho para o MiraBox Space. Para lojas de fora, o FBT Deck fica de olho na pasta **Downloads**: quando chega um plugin novo, aparece um aviso no canto da tela e na página de configuração, com o botão **Instalar**. Se o plugin for protegido, o aviso já diz isso antes. O aviso pode ser desligado na aba Loja.

### Plugins do Touch Portal

O FBT Deck também roda plugins do **Touch Portal** (pastas com `entry.tp`, distribuídas como arquivos `.tpp`). Instale o `.tpp` pelo **Instalar plugin…**, ou use os que já estão na pasta do Touch Portal pela aba **Outros plugins**. As ações aparecem na aba Ações como as outras; a configuração de cada botão (textos, listas, liga/desliga) é gerada a partir do `entry.tp`, e dá para mostrar no botão o valor de um estado do plugin (ex.: cena atual). As configurações gerais do plugin ficam na mesma tela.

O FBT Deck faz o papel do Touch Portal na porta local 12136, então **o programa Touch Portal precisa estar fechado** para os plugins dele rodarem aqui. Plugins feitos em Java precisam do Java instalado, como no Touch Portal. Sliders (connectors) e eventos do Touch Portal não se aplicam aos botões do celular.

### Plugins protegidos

Alguns plugins da loja da Elgato (por exemplo Twitch, Volume Controller e Stream Stickers) vêm com o `manifest.json` criptografado, e só o programa original consegue abrir. Isso pode acontecer com plugins de outras marcas também. O FBT Deck não tenta quebrar essa proteção: esses plugins aparecem com um **🔒 Protegido** em Outros plugins e em Meus plugins, sem os botões Usar e Copiar, e a instalação deles é recusada com uma mensagem explicando o motivo. Ferramentas que não têm botões (como a Icon Library da Elgato) aparecem como **Sem botões**.

### Ícones dos botões

Na configuração, selecione a tecla e, em **Ícone**:

- clique no quadrado para escolher uma imagem (PNG, JPG, GIF, WebP ou SVG), ou **arraste a imagem direto para cima da tecla**;
- ou digite um **emoji ou texto**, escolha as cores e clique em **Usar**.

Ações com 2 estados (liga/desliga) podem ter um ícone para cada estado. Se o plugin troca a imagem sozinho (um relógio, por exemplo), marque **Manter meu ícone** para o seu ícone ficar fixo. O botão **Restaurar** volta ao ícone do plugin.

### Arrastar e soltar

Na configuração:

- **Ação → botão:** arraste uma ação da lista da direita para o botão desejado. Se o botão já tiver uma ação, o FBT Deck pede confirmação antes de substituir.
- **Botão → outro botão:** move o botão. Se o lugar estiver ocupado, os dois trocam de posição. Título, ícone, cores e configurações vão junto.
- **Botão → aba de outra página:** leva o botão para a mesma posição na outra página.
- **Imagem → botão:** vira o ícone do botão.

### Título, fundo e apagar botões

- **Título:** escreva o texto que quiser (Enter salva, Shift+Enter quebra a linha) ou clique em **Usar o do plugin**. Também dá para esconder o título, escolher a posição (**Em cima**, **No meio** ou **Embaixo**), o tamanho e a cor. **Padrão** volta tudo ao que o plugin define.
- **Fundo:** escolha uma cor de fundo. Marque **Esconder o ícone** para o botão ficar só com a cor e o texto.
- **Apagar um botão:** selecione o botão e aperte **Delete** (ou clique em **Apagar botão**). O FBT Deck pede confirmação antes de apagar.

| Tipo de plugin | Como roda |
|---|---|
| Node.js (SDK v2) | Com o Node embutido |
| Executável (`.exe`) | Direto |
| HTML (SDK clássico) | No Edge do Windows, escondido, aberto só se algum plugin HTML estiver em uso |

### Rodando a partir do código (desenvolvimento)

Com o Node.js 20+ instalado, rode `node host.js` dentro de `host/`. Nesse modo, os dados ficam em `host/data/`.

## Usando no celular

### Pelo navegador

O jeito mais fácil é o **QR code**: no PC, clique em **📱 Conectar celular (QR code)** na configuração (ou no item **Conectar celular** do menu do ícone perto do relógio) e aponte a câmera do celular. O FBT Deck abre **já pareado**, sem digitar PIN nem endereço. Na primeira vez que o programa abre, a janela do QR code já aparece sozinha.

Também dá para digitar o endereço no navegador do celular e usar o **PIN**:

- **`http://192.168.x.x/`:** o endereço com números, que funciona em qualquer celular. A configuração mostra o endereço certo e esconde os que não funcionam (como `169.254.x.x`, de placas de rede sem conexão, e os de adaptadores virtuais).
- **`http://fbtdeck.local/`:** um nome fixo na rede local, sem número de IP. Funciona no iPhone, no Windows e no Mac. O navegador do Android não abre endereços `.local`: no Android, use o QR code ou o app.

O FBT Deck responde na porta 80, a porta padrão da web, por isso o endereço não precisa de `:3900`. Se outro programa do PC já usar a porta 80 (um servidor web, por exemplo), o FBT Deck avisa no log e os endereços continuam com `:3900`, que sempre funciona. Para desligar a porta 80, use `"webPort": 0` no `config.json`.

Um endereço `.com` (como `fbtdeck.com`) não serve para isso: ele é procurado na internet, e não no seu PC.

- **Trocar de página arrastando:** arraste para a esquerda (próxima) ou para a direita (anterior). Para um arrasto não apertar nada sem querer, o botão aciona ao soltar o dedo ou ao segurar parado. Isso pode ser desligado no **⚙** ("Arrastar para os lados troca de página"), e aí o botão volta a acionar no instante do toque.
- **Tela cheia (sem a barra de endereço):** no Android, basta tocar na tela; o FBT Deck entra em tela cheia sozinho. Isso pode ser desligado no botão **⚙**, que também tem a opção "Tela cheia agora".
- **iPhone/iPad:** o Safari não deixa esconder a barra numa página comum. Toque em **Compartilhar → Adicionar à Tela de Início** e abra pelo ícone novo, que abre sem a barra. O botão ⚙ mostra esse passo a passo.



### Pelo app Android

Baixe o APK em **Actions → APK Android → último build → Artifacts**, ou na página de **Releases** quando houver uma tag `v*`. Instale permitindo "fontes desconhecidas".

O app procura o PC sozinho. Se não encontrar, digite `IP:porta`. O botão **Voltar** e o botão **Trocar PC** levam à tela de escolha.

#### Assinatura do APK (para instalar atualizações por cima)

Sem configuração, o APK sai assinado com uma chave de debug que muda a cada build. Nesse caso, você precisa desinstalar a versão antiga antes de instalar a nova. Para ter uma chave fixa:

```bash
keytool -genkeypair -v -keystore fbt.jks -alias fbt -keyalg RSA -keysize 2048 -validity 10000
base64 -w0 fbt.jks   # copie a saída
```

No GitHub, em **Settings → Secrets and variables → Actions**, crie os secrets `FBT_KEYSTORE_BASE64` (a saída acima), `FBT_KEYSTORE_PASSWORD`, `FBT_KEY_ALIAS` (`fbt`) e `FBT_KEY_PASSWORD`. **Nunca** faça commit do `.jks`.

Para compilar localmente, abra a pasta `android/` no Android Studio, ou rode `gradle assembleRelease` dentro dela.

## Segurança

- A porta dos plugins (39196, ou outra livre se essa estiver ocupada) só aceita conexões do próprio PC.
- A página de configuração só abre no próprio PC.
- O celular precisa de um token, que recebe ao digitar o PIN. Depois de 5 PINs errados, o host bloqueia novas tentativas por 1 minuto.
- A configuração recusa pedidos vindos de outros sites (verificação de Origin e Host), o que bloqueia CSRF e DNS rebinding.
- Para gerar PIN e token novos, apague `pin` e `token` em `config.json` (dentro de `%APPDATA%\FBT Deck Mobile`) e reinicie o FBT Deck pelo ícone.

## O que já funciona do SDK

- **Host → plugin:** `deviceDidConnect`/`Disconnect`, `willAppear`/`willDisappear`, `keyDown`/`keyUp`, `didReceiveSettings`, `didReceiveGlobalSettings`, `propertyInspectorDidAppear`/`Disappear` e `sendToPlugin`.
- **Plugin → host:** `setImage`, `setTitle`, `setState`, `setSettings`/`getSettings`, `setGlobalSettings`/`getGlobalSettings`, `sendToPropertyInspector`, `showOk`, `showAlert`, `openUrl` e `logMessage`.
- **Property Inspector:** aparece na configuração do PC, com a ponte completa de settings e de mensagens entre o PI e o plugin.
- **Páginas:** várias páginas, ações internas (próxima página, página anterior, ir para a página N) e navegação pelo celular.
- **Estados automáticos:** ações com 2 estados alternam sozinhas.

## Testes

```bash
cd host && npm test
```

O teste sobe o host com dados temporários e simula o celular e o Property Inspector. Ele também testa a atualização de versões antigas e roda o Fabeta OBS Plugin contra um OBS simulado (obs-websocket v5). O teste do plugin HTML precisa de Chrome ou Edge instalado.

## Próximas etapas

- Adaptadores para plugins da Mirabox (Stream Dock) e da Ulanzi
- Pastas, multi-actions e troca de perfil por aplicativo
- Dials e touch-strip (estilo Stream Deck+)
