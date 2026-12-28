# Transcritor Whisper Local

Interface web simples para transcrever áudios e vídeos **100% offline**, direto no seu computador, com dicionário fonético editável e leitura interativa por minutagem.

O código desta interface foi desenvolvido com auxílio de inteligência artificial.

## O que você consegue fazer

- Enviar áudios ou vídeos arrastando e soltando na tela (`.mp3`, `.wav`, `.m4a`, `.mp4`, `.mkv`, `.mov`, `.ogg`, entre outros).
- Informar nomes próprios ou o assunto da gravação para melhorar a precisão logo na primeira passada.
- Acompanhar o progresso em tempo real, com uso automático de **GPU NVIDIA (CUDA)**, **GPU Vulkan** ou **CPU**.
- Revisar frase a frase na aba **Interativo**:
  - passe o mouse sobre uma frase para ver a minutagem acima dela;
  - clique na frase para abrir o botão **Escutar** e ouvir exatamente daquele ponto;
  - use o modo **Tela cheia** para ler com mais conforto.
- Copiar ou baixar o resultado em **Texto** (`.txt`) e **SRT** (`.srt`).
- Ajustar um **dicionário personalizado** (`dicionario.txt`) com termos corretos ou substituições diretas (`errado = certo`) e clicar em **Reaplicar dicionário** para corrigir o texto na hora sem rodar o Whisper de novo.
- Ver explicações rápidas em qualquer momento pelo botão **Como usar** ou passando o mouse sobre os ícones **`?`**.

## O que cada programa faz (em linguagem simples)

Para funcionar sem depender de servidores pagos ou envio de áudio para a nuvem, o projeto usa três ferramentas gratuitas e conhecidas:

- **Node.js:** é o que **faz o aplicativo abrir no seu navegador** (em `http://localhost:3456`) e conversar com os arquivos do seu computador. Você não precisa saber programar nem rodar `npm install`.
- **FFmpeg:** é o programa que **lê qualquer áudio ou vídeo** (`.mp3`, `.mp4`, `.m4a`, `.mov`, `.mkv` etc.) e **converte para o formato que o Whisper entende** (`WAV 16 kHz mono`). Sem ele, o Whisper não consegue abrir vídeos nem a maioria dos áudios comuns.
- **whisper.cpp:** é a versão leve e local do **Whisper**, que transforma a fala em texto direto no seu PC. Quando você abre a interface pela primeira vez em um computador que ainda não tem o motor, **ela mostra uma janela visual pedindo a sua permissão antes de baixar qualquer arquivo**. Essa configuração é feita apenas uma vez e, se preferir, você pode baixar tudo manualmente.
  - Por que essa versão (`whisper.cpp`) é boa? Porque é rápida, roda 100% offline (seus áudios nunca saem do computador), aproveita placa de vídeo quando existe e funciona bem mesmo só na CPU.

### Qual modelo de voz escolher?

- **`ggml-large-v3-turbo-q5_0.bin` (~547 MB):** recomendado para a maioria das pessoas. Entrega **alta precisão em português** com excelente velocidade.
- **`ggml-small-q5_1.bin` (~190 MB):** indicado para **computadores mais simples ou sem placa de vídeo**, pois é mais leve e rápido na CPU.

## Como baixar e executar localmente

### Passo 1: Instale o Node.js (obrigatório para abrir o app)

1. Acesse [nodejs.org](https://nodejs.org/).
2. Baixe a versão **LTS** (recomendada para a maioria dos usuários).
3. Abra o instalador e clique em avançar até concluir.

Para conferir se deu certo, abra o terminal (ou Prompt de Comando) e digite `node -v`. Se aparecer um número de versão (ex.: `v20` ou `v22`), está pronto.

### Passo 2: Baixe este projeto

Clique no botão verde **Code** aqui no GitHub e escolha **Download ZIP** (ou clone com `git clone`), depois extraia a pasta em um lugar fácil, como `Downloads`.

### Passo 3: Abra o aplicativo

- **No Windows:** dê um duplo clique em `iniciar_windows.bat`.
  - *Aviso do Windows:* como é um arquivo `.bat` baixado da internet, o Windows pode bloquear na primeira vez. Se aparecer a tela azul de proteção, clique em **Mais informações** e depois em **Executar mesmo assim**. Se continuar bloqueado, clique com o **botão direito** em `iniciar_windows.bat`, vá em **Propriedades**, marque **Desbloquear** no fim da janela e clique em **OK**.
- **No Linux, macOS ou pelo terminal:** dentro da pasta do projeto, execute:

```bash
node server.js
```

O endereço `http://localhost:3456` vai abrir no navegador.

### Passo 4: Deixe o app checar (ou instalar) FFmpeg, whisper.cpp e o modelo

Antes de pedir qualquer download, o sistema **verifica automaticamente** se você já tem o `FFmpeg`, o `whisper.cpp` e algum modelo `ggml-*.bin` no computador (na pasta do projeto, no `PATH`, em `Downloads`, `Desktop` ou `Documents`).

Se faltar algum item:

- **No Windows (jeito mais fácil):** vai aparecer uma janela visual explicando o que falta e pedindo sua autorização. Basta clicar em **Autorizar e baixar agora** e aguardar.
- **No macOS, Linux ou se preferir fazer manualmente:**

#### Como baixar o FFmpeg manualmente

- **Windows:**
  - Pelo terminal: `winget install Gyan.FFmpeg`
  - Ou baixe em [gyan.dev/ffmpeg/builds](https://www.gyan.dev/ffmpeg/builds/) (`ffmpeg-release-essentials.zip`), extraia e copie `ffmpeg.exe` para `bin/ffmpeg/`.
- **macOS:** `brew install ffmpeg`
- **Linux (Ubuntu/Debian):** `sudo apt install ffmpeg`

#### Como baixar o whisper.cpp e o modelo manualmente

- **Binários do whisper.cpp:** baixe na página oficial de releases de [ggml-org/whisper.cpp](https://github.com/ggml-org/whisper.cpp/releases) (versão CPU ou CUDA para placas NVIDIA).
- **Modelos GGML:** baixe no repositório [ggerganov/whisper.cpp no Hugging Face](https://huggingface.co/ggerganov/whisper.cpp/tree/main).

Depois organize dentro da pasta do projeto assim:

```text
transcritor-whisper-local/
├── server.js
├── index.html
├── dicionario.txt
├── iniciar_windows.bat
├── bin/
│   ├── whisper-gpu/      # (opcional) whisper-cli.exe com CUDA + DLLs
│   ├── whisper-vulkan/   # (opcional) whisper-cli.exe com Vulkan + DLLs
│   ├── whisper-cpu/      # whisper-cli.exe (CPU) + DLLs
│   └── ffmpeg/           # (opcional) ffmpeg.exe se não estiver no PATH
└── modelos/
    └── ggml-large-v3-turbo-q5_0.bin
```

Se você já guarda o Whisper ou os modelos em outra pasta (como `D:\` ou outro disco), basta informar esse caminho no campo **“Já tem o Whisper ou os modelos em outra pasta?”** dentro da janela de configuração.

### Variáveis de ambiente opcionais

Se preferir configurar pelo terminal sem copiar arquivos:

- `PORT`: porta do servidor (padrão `3456`).
- `WHISPER_BIN`: caminho completo do executável `whisper-cli`.
- `WHISPER_MODEL`: caminho completo do modelo `ggml-*.bin`.
- `FFMPEG_BIN`: caminho completo do executável `ffmpeg`.

## Estrutura do projeto

- `server.js`: servidor HTTP local, detecção/instalação consentida do motor, conversão de áudio, execução do `whisper.cpp` e pós-correção fonética.
- `index.html`: interface web em arquivo único com player sincronizado, modo interativo, ícones `?` e janelas de ajuda e configuração.
- `dicionario.txt`: lista de termos e regras de substituição.
- `iniciar_windows.bat`: atalho para abrir o servidor no Windows.
