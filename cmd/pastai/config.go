package main

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io/fs"
	"net"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// configFile is optional; the daemon reads it in the data directory on every start.
const configFile = "config.json"

type options struct {
	listen    []string
	publicURL string
	idle      time.Duration
}

// parseOptions reads the options of the daemon: flags come before environment
// variables, then the configuration file, then defaults. It exits when flags are wrong.
func parseOptions(dir string, args []string) (options, error) {
	// Reported after parsing, so that --help works with a broken file.
	o, configErr := readConfig(filepath.Join(dir, configFile))
	flags := flag.NewFlagSet("pastai", flag.ExitOnError)
	flags.Usage = func() {
		fmt.Fprint(flags.Output(), usage)
		flags.PrintDefaults()
	}
	listen := flags.String("listen", env("PASTAI_LISTEN", strings.Join(o.listen, ",")), "listen addresses, separated by commas (PASTAI_LISTEN)")
	flags.StringVar(&o.publicURL, "public-url", env("PASTAI_PUBLIC_URL", o.publicURL), "address other devices use, usually HTTPS of a reverse proxy; for pairing links (PASTAI_PUBLIC_URL)")
	flags.DurationVar(&o.idle, "idle-timeout", o.idle, "how long a session is idle before its omp process stops")
	_ = flags.Parse(args)
	if configErr != nil {
		return o, configErr
	}
	if flags.NArg() > 0 {
		return o, fmt.Errorf("unexpected argument: %s", flags.Arg(0))
	}
	o.listen = strings.Split(*listen, ",")
	for i := range o.listen {
		o.listen[i] = strings.TrimSpace(o.listen[i])
	}
	return o, checkListen(o.listen)
}

// readConfig returns the options of a configuration file, and defaults for what
// it does not set.
func readConfig(path string) (options, error) {
	o := options{listen: []string{"127.0.0.1:7717"}, idle: 10 * time.Minute}
	file, err := os.Open(path)
	if errors.Is(err, fs.ErrNotExist) {
		return o, nil
	}
	if err != nil {
		return o, err
	}
	defer file.Close()
	var config struct {
		Listen      []string `json:"listen"`
		PublicURL   string   `json:"publicUrl"`
		IdleTimeout string   `json:"idleTimeout"`
	}
	decoder := json.NewDecoder(file)
	// A misspelled option must not be ignored silently.
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&config); err != nil {
		return o, fmt.Errorf("%s: %w", path, err)
	}
	if len(config.Listen) > 0 {
		if err := checkListen(config.Listen); err != nil {
			return o, fmt.Errorf("%s: %w", path, err)
		}
		o.listen = config.Listen
	}
	o.publicURL = config.PublicURL
	if config.IdleTimeout != "" {
		if o.idle, err = time.ParseDuration(config.IdleTimeout); err != nil {
			return o, fmt.Errorf("%s: idleTimeout: %w", path, err)
		}
	}
	return o, nil
}

// checkListen refuses what net.Listen would take for any port on all interfaces,
// such as the empty address after a trailing comma.
func checkListen(addresses []string) error {
	for _, address := range addresses {
		if _, port, err := net.SplitHostPort(address); err != nil || port == "" {
			return fmt.Errorf("invalid listen address %q, expected host:port", address)
		}
	}
	return nil
}
