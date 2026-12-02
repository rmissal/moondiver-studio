import { execSync } from 'child_process';
import * as os from 'os';

const isWin = os.platform() === 'win32';

console.log('=======================================================');
console.log('🚀 Moondiver Studio - Universal Setup');
console.log('=======================================================\n');

try {
  // 1. Install Node Dependencies
  console.log('\x1b[33m[1/4] Installing Node.js dependencies...\x1b[0m');
  execSync('npm install', { stdio: 'inherit' });
  console.log('\x1b[32m✅ Node.js modules installed.\x1b[0m\n');

  // 2. Find Python Command
  let pyCmd = 'python3';
  try {
    execSync('python3 --version', { stdio: 'ignore' });
  } catch (e) {
    if (isWin) {
      try {
        execSync('python --version', { stdio: 'ignore' });
        pyCmd = 'python';
      } catch (err) {
        throw new Error('Python was not found. Please install Python 3.', { cause: err });
      }
    } else {
      throw new Error('python3 was not found. Please install Python 3.', { cause: e });
    }
  }

  // 3. Install PyTorch, Demucs, Chord Detection, De-Harsh DSP & Faster-Whisper
  console.log(`\x1b[33m[2/4] Installing PyTorch, Demucs, DSP & Whisper libraries via ${pyCmd}...\x1b[0m`);
  console.log('\x1b[90mThis may take a few minutes depending on your internet connection...\x1b[0m');

  if (isWin) {
    // Windows: Install CUDA-accelerated PyTorch
    execSync(
      `${pyCmd} -m pip install --pre torch torchvision torchaudio --index-url https://download.pytorch.org/whl/nightly/cu128 --upgrade`,
      { stdio: 'inherit' }
    );
  } else {
    // Mac/Linux: Install Default PyTorch (MPS/CUDA)
    execSync(`${pyCmd} -m pip install torch torchvision torchaudio`, { stdio: 'inherit' });
  }

  // Install Demucs, Chord Detector (librosa/scipy/numpy), Vocal De-Harsh (soundfile/lameenc), and Lyrics Transcriber (faster-whisper)
  execSync(`${pyCmd} -m pip install -r requirements.txt`, { stdio: 'inherit' });
  console.log(
    '\x1b[32m✅ AI stem separation, chord detection, vocal de-harsh, and Whisper lyrics libraries installed.\x1b[0m\n'
  );

  // 4. Verify Python Modules
  console.log('\x1b[33m[3/4] Verifying installed Python DSP & AI modules...\x1b[0m');
  execSync(
    `${pyCmd} -c "import torch, demucs, librosa, scipy, numpy, soundfile, lameenc, faster_whisper; print('PyTorch CUDA available:', torch.cuda.is_available())"`,
    { stdio: 'inherit' }
  );
  console.log('\x1b[32m✅ All Python dependencies verified.\x1b[0m\n');

  // 5. Smart App Control Bypass (Windows Only)
  console.log('\x1b[33m[4/4] Configuring system security...\x1b[0m');
  if (isWin) {
    console.log("\x1b[90mRemoving 'Mark of the Web' for Windows 11 Smart App Control...\x1b[0m");
    const sitePackages = execSync(`${pyCmd} -c "import site; print(site.getusersitepackages())"`).toString().trim();
    if (sitePackages) {
      execSync(
        `powershell -Command "Get-ChildItem -Path '${sitePackages}' -Recurse | Unblock-File -ErrorAction SilentlyContinue"`,
        { stdio: 'inherit' }
      );
      console.log('\x1b[32m✅ Windows Smart App Control configured successfully!\x1b[0m');
    }
  } else {
    console.log('\x1b[32m✅ macOS/Linux does not require security bypass. Skipped.\x1b[0m');
  }

  console.log('\n=======================================================');
  console.log('🎉 Setup complete! Moondiver Studio is ready for use.');
  console.log('Start the app with: npm run ui');
  console.log('=======================================================\n');
} catch (error) {
  console.error('\n\x1b[31m❌ An error occurred:\x1b[0m', error.message);
  process.exit(1);
}
