# Threshold SQL
## Brand direction & visual identity

**Status:** nome e direzione creativa scelti, da validare prima del lancio pubblico.

> Decisioni applicate nel progetto (D015, D016): resta il supporto Linux + macOS + Windows (D001), quindi la descrizione pubblica non cita Linux: **"A fast, reliable SQL client."** Font UI: **Inter**. Codice: **JetBrains Mono**. **Palette: tema [Nur](https://nur-theme.fenu.dev/)** (Dark e Light) al posto della palette del §4, con Laguna come accento principale e luminosità corretta per WCAG AA (vedi D016).

### 1. Nome e posizionamento

**Threshold SQL**

Un client SQL desktop progettato per Linux, con un'attenzione particolare a velocità, affidabilità e qualità dell'esperienza utente.

Il nome *Threshold* significa "soglia": il punto di passaggio tra due ambienti, tra ciò che è visibile e ciò che si trova oltre. È una parola inglese autentica, evocativa e adatta a un prodotto internazionale.

L'ispirazione atmosferica viene in parte da *Control*, videogioco di cui il fondatore è appassionato: architetture enigmatiche, ambienti istituzionali, brutalismo e luoghi che sembrano nascondere qualcosa. Il riferimento deve restare una backstory, non diventare un tema esplicito del prodotto.

L'aggiunta di **SQL** chiarisce la categoria senza sacrificare la personalità del nome.

**Descrizione del prodotto**

> A fast, reliable SQL client for Linux.

Per la prima versione, il focus funzionale è MySQL e MariaDB. L'eventuale supporto ad altri database potrà arrivare in seguito senza dover rinominare il prodotto.

### 2. Personalità del brand

Threshold SQL deve trasmettere:

- **Precisione:** ogni dettaglio ha una funzione; niente elementi decorativi superflui.
- **Affidabilità:** stati, errori e operazioni devono essere comprensibili e prevedibili.
- **Velocità:** l'applicazione deve apparire immediata, reattiva e leggera.
- **Controllo:** l'utente deve sapere sempre cosa sta accadendo durante l'esecuzione di una query.
- **Mistero contenuto:** un'atmosfera architettonica e leggermente enigmatica, senza compromettere leggibilità e usabilità.

Non deve sembrare un terminale hacker, un videogioco horror o una dashboard fantascientifica. È prima di tutto uno strumento di lavoro professionale.

### 3. Moodboard

**Parole chiave**

Brutalismo architettonico · Spazi liminali · Cemento scuro · Acciaio spazzolato · Segnaletica istituzionale · Porte monumentali · Geometrie essenziali · Luce calda in uno spazio freddo · Silenzio visivo.

**Riferimenti visivi**

- Corridoi e architetture brutaliste, con prospettive profonde e geometrie nette.
- Porte, telai e aperture che suggeriscono un passaggio verso un altro spazio.
- Segnaletica tecnica e istituzionale, fatta di linee, codici e tipografia sobria.
- Materiali opachi: cemento, grafite, acciaio e vetro fumé.
- Contrasti controllati tra superfici scure e piccoli dettagli luminosi color ambra.

L'atmosfera deve emergere soprattutto dalla composizione, dalle proporzioni e dalla luce, non da texture elaborate o immagini di sfondo.

### 4. Direzione cromatica

> **Sostituita da D016:** l'app usa il tema Nur (`#23272b` Ossidiana, `#e2dbc4` Orbace, accento Laguna `#8ebdb6`; variante Light su Orbace Chiaro `#f8f5ed`). La tabella sotto resta come riferimento della proposta iniziale.

Palette iniziale proposta, da verificare nel design system e nei test di accessibilità.

| Ruolo | Colore | Hex |
|---|---|---|
| Background principale | Grafite profonda | `#111416` |
| Superfici | Carbone | `#191E21` |
| Superfici elevate | Acciaio scuro | `#252C30` |
| Testo principale | Bianco freddo | `#E8EAE7` |
| Testo secondario | Grigio minerale | `#A0A8AA` |
| Accent principale | Ambra segnaletica | `#D9A15B` |
| Accent secondario, opzionale | Verde ossidato | `#7E9D92` |

L'ambra è il segnale visivo distintivo: usarla per focus, selezioni, azioni importanti e piccoli dettagli del logo. Non deve colorare indiscriminatamente tutta l'interfaccia.

Il verde ossidato può essere utilizzato con moderazione per dettagli secondari, ma è preferibile mantenere un solo accent principale.

Gli stati di successo, warning ed errore richiedono colori semanticamente distinguibili, icone e testo: mai affidarsi al solo colore per comunicare un risultato.

### 5. Logo e simbolo

> **Scelto (D017):** concept B "Broken jamb" (telaio con lo stipite destro interrotto e spostato verso l'esterno, base aperta), su griglia 8×8. File finali in `design/logo/final/`, generati da `dev/design/build_logo.py`.

Il logo dovrebbe essere costruito attorno al concetto di soglia, non a quello di database.

**Concept preferito:** un'apertura geometrica racchiusa in un telaio rettangolare, con una linea verticale spostata o interrotta che suggerisca un ingresso.

Il simbolo dovrebbe essere:
- geometrico e riconoscibile anche a 16–24 px;
- leggibile in monocromia;
- utilizzabile come icona dell'applicazione, favicon e avatar GitHub;
- privo di gradienti obbligatori o dettagli fini;
- coerente con le geometrie dell'interfaccia.

Il logotipo utilizzerà la grafia **Threshold SQL**, con Threshold predominante e SQL trattato come descrittore. Si può sperimentare con maiuscole e minuscole, ma la forma ufficiale del nome resterà Threshold SQL.

Evitare simboli ovvi come database cilindrici, elefanti, parentesi SQL o terminali.

### 6. Tipografia

**Interfaccia:** Geist Sans oppure Inter. Entrambe consentono una resa sobria, contemporanea e leggibile.

**Codice:** JetBrains Mono. Deve essere confortevole per sessioni prolungate di lettura e modifica SQL.

**Gerarchia:**
- titoli compatti, senza dimensioni eccessive;
- label e metadati discreti;
- valori tabellari leggibili e ben allineati;
- codice con interlinea adeguata e distinzione chiara tra sintassi, numeri e stringhe.

Evitare caratteri futuristici, tipografie distressed e font display troppo caratterizzanti.

### 7. Indicazioni grafiche per l'interfaccia

La UI deve combinare un'estetica scura e architettonica con convenzioni solide da applicazione desktop.

**Layout**
- sidebar strutturata per connessioni e schema;
- area di lavoro centrale dedicata a editor SQL e risultati;
- separatori sottili e superfici differenziate tramite piccoli cambi di tonalità;
- pannelli ridimensionabili e scorciatoie da tastiera coerenti.

**Interazioni**
- transizioni brevi e discrete;
- feedback immediato dopo ogni comando;
- nessuna animazione che ritardi l'esecuzione di un'operazione;
- focus keyboard ben visibile;
- stati di caricamento distinti da errori, cancellazioni e risultati vuoti.

**Risultati SQL**
- griglia densa ma leggibile;
- numeri e valori tabellari allineati;
- colonne ridimensionabili;
- selezione evidente;
- rendering progressivo dei risultati quando possibile.

**Feedback e affidabilità**
- mostrare il tempo trascorso e il numero di righe ricevute;
- distinguere tra query in corso, cancellazione richiesta, cancellazione confermata e risultato sconosciuto;
- presentare il messaggio esplicativo dell'errore prima del dettaglio tecnico;
- offrire dettagli diagnostici copiabili senza sommergere l'utente di informazioni.

La qualità percepita deve derivare dalla reattività reale e dalla chiarezza degli stati, non da effetti visivi.

### 8. Cosa evitare

- Estetica cyberpunk con neon ovunque.
- Verde fosforescente su nero come unico linguaggio visivo.
- Effetti glassmorphism, glow e gradienti usati indiscriminatamente.
- Texture di cemento o rumore applicate ai pannelli dell'interfaccia.
- Riferimenti letterali a *Control*, loghi, simboli o asset del gioco.
- Dashboard piene di card e grandi metriche decorative.
- Animazioni che nascondano ritardi o rendano incerti gli stati operativi.
- Messaggi di errore criptici o feedback esclusivamente cromatico.

### 9. Sintesi della direzione creativa

**Threshold SQL è uno strumento tecnico preciso, racchiuso in un'identità visiva ispirata ad architetture brutaliste e spazi enigmatici.**

Il brand deve essere riconoscibile senza essere invadente. L'atmosfera suggerisce un mondo da esplorare; l'interfaccia, invece, deve essere immediata, pragmatica e affidabile.

La priorità resta sempre la qualità del lavoro con il database. Il mood è la cornice, non il prodotto.

### 10. Prossimi passi

1. Verificare disponibilità del nome per repository GitHub, domini e marchi registrati.
2. Sviluppare 2–3 concept del simbolo basati sulla soglia geometrica.
3. Creare un mini design system con palette, tipografia, spaziature, stati e componenti.
4. Applicare la direzione creativa al workspace principale: sidebar, editor SQL e griglia dei risultati.
5. Validare contrasto, densità informativa, navigazione da tastiera e comportamento con query lunghe.

Il nome resta provvisorio fino al completamento della verifica di disponibilità.
