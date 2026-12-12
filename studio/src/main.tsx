import React from 'react';
import ReactDOM from 'react-dom/client';
import './design/tokens.css';
import { App } from './App.tsx';
import { registerMiseMakerSdkGlobal } from './sdk/index.ts';

registerMiseMakerSdkGlobal();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
