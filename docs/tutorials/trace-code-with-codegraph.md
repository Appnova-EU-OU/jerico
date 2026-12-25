# Trace code with Codegraph and save tokens

[All tutorials](README.md) · [Back to Jerico](../../README.md)

[![Tutorial 09 preview](../media/tutorials/09-trace-code-with-codegraph.webp)](../media/tutorials/09-trace-code-with-codegraph.mp4)

**[Watch / download the MP4](../media/tutorials/09-trace-code-with-codegraph.mp4)** · 0:14 · Official short recording

[EN captions](../media/tutorials/09-trace-code-with-codegraph.en.vtt) · [TR captions](../media/tutorials/09-trace-code-with-codegraph.tr.vtt)

> Use Codegraph to find a listener and its cleanup by symbol instead of reading a whole file, and see how Jerico estimates the tokens saved.

Source: https://jerico.appnova.io/guide/tutorials/trace-code-with-codegraph
Tutorial 09 of the Jerico tutorials (https://jerico.appnova.io/guide/tutorials).

_This tutorial replays a recorded demo project (Orbit Studio). Names, issue numbers, models and figures are illustrative._

The question in this tutorial is when the app starts listening for activity and when it stops. Instead of opening the whole source file, the agent asks Codegraph, Jerico’s code index, for the ActivityPanel symbol and reads the listener and its cleanup together.

The token counter starts at about 600 tokens saved across projects, 360 of them in Orbit Studio. The lookup avoids reading a 23,040-byte file. For Claude, Jerico estimates the saving by dividing the file size in bytes by 80, with a 256 KB cap per file, so this lookup adds about 288 tokens and the total reaches about 888. These figures come from the demo; real savings depend on the file and the agent.

## Steps

### 1. Find the right code

When does the app start listening for activity? When does it stop?

### 2. Start at 600 tokens

The counter includes every project. Orbit Studio accounts for 360 of the 600 tokens saved so far.

### 3. Read one symbol

Codegraph finds ActivityPanel. The agent reads the listener and its cleanup without opening the whole file.

### 4. ≈288 tokens saved

The agent skips a 23,040-byte file read. In this Claude example, 23,040 ÷ 80 adds about 288 tokens to the total.

## Transcript

Where does the Activity listener start and stop? The demo starts with ≈600 tokens saved across projects. Codegraph locates ActivityPanel in the index. The agent reads the listener and its cleanup together. One lookup saves ≈288 tokens here. Total savings rise from 600 to ≈888 tokens.

## FAQ

### How does Codegraph save tokens?

Codegraph looks up a symbol and returns the relevant source. In the demo, Claude reads the ActivityPanel listener without loading the full 23,040-byte file. Jerico estimates a saving of 288 tokens for that lookup. Actual savings depend on the file and the agent.
