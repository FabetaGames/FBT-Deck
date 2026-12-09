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
| `android/` | App Android em Java puro (WebView), sem bibliotecas extras |
| `.github/workflows/` | Gera o APK e roda os testes do host a cada push |

## Usando no PC

1. Instale o **Node.js 20+** (https://nodejs.org).
2. Rode `node host.js` dentro de `host/`. No Windows, dê dois cliques em `host/iniciar.cmd`.
3. Abra a configuração em `http://127.0.0.1:3900/config`. Lá você monta as páginas, escolhe a ação de cada tecla e ajusta as configurações de cada ação (o Property Inspector do plugin).
4. Na primeira vez, o Windows pergunta sobre o firewall. Permita o acesso em **redes privadas**: o celular usa a porta 3900 (TCP) e a 3901 (UDP).

### Plugins

Copie as pastas `*.sdPlugin` para `host/plugins/`, ou adicione outras pastas em `host/data/config.json`:

```json
"pluginDirs": ["./plugins", "%APPDATA%\\Elgato\\StreamDeck\\Plugins"]
```

Não deixe o software da Elgato aberto ao mesmo tempo usando a mesma pasta, senão o plugin roda duas vezes.

| Tipo de plugin | Como roda |
|---|---|
| Node.js (SDK v2) | Com o Node do próprio PC |
| Executável (`.exe` / binário Mac) | Direto |
| HTML (SDK clássico) | Num Edge/Chrome headless que você já tem instalado. Ele só abre se algum plugin HTML estiver em uso |

## Usando no celular

### Pelo navegador

Abra no celular o endereço que aparece no terminal (por exemplo `http://192.168.0.10:3900`) e digite o **PIN**. Dá para usar "Adicionar à tela inicial".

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

- A porta dos plugins (28196) só aceita conexões do próprio PC.
- A página de configuração só abre no próprio PC.
- O celular precisa de um token, que recebe ao digitar o PIN. Depois de 5 PINs errados, o host bloqueia novas tentativas por 1 minuto.
- Para gerar PIN e token novos, apague `pin` e `token` em `host/data/config.json`.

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

O teste sobe o host com dados temporários e simula o celular e o Property Inspector. O teste do plugin HTML precisa de Chrome ou Edge instalado.

## Próximas etapas

- Adaptadores para plugins da Mirabox (Stream Dock) e da Ulanzi
- Pastas, multi-actions e troca de perfil por aplicativo
- Dials e touch-strip (estilo Stream Deck+)
